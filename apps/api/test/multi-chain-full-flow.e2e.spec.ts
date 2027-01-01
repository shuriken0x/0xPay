import {
  ChainAdapterRegistry,
  type BuiltTransfer,
  type ChainAdapter,
  type ChainCapabilities,
  type DeriveAddressInput,
  type DerivedAddress,
  type FeeEstimate,
  type ObservedDeposit,
  type SignedTransferRequest,
  type TxConfirmationStatus,
  type WatchSet,
} from "@chains"
import { Blockchain, BlockchainFamily, FiatCurrency, Token, TokenService } from "@share"
import { chargeWallets, deposits, users, webhooks } from "@share/db/schema"
import {
  ChargeInvoiceStatus,
  DepositStatus,
  InvoiceEvent,
  Role,
  TransferExecutionStatus,
  WebhookStatus,
  WebhookType,
} from "@share/entities"
import type { ChargeResponse, InvoiceResponse } from "@share/schemas"
import { eq } from "drizzle-orm"
import crypto from "node:crypto"
import http from "node:http"
import type { AddressInfo } from "node:net"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { BlockIndexerService, DepositsService } from "../src/modules/deposits"
import { LedgerService } from "../src/modules/ledger"
import { ProjectsService } from "../src/modules/projects"
import { EnergyFundingService, ForwardingService, WithdrawalsService } from "../src/modules/treasury"
import { verifyWebhookSignature, WEBHOOK_SIGNATURE_HEADER, WebhooksService } from "../src/modules/webhooks"
import { createTestDataSource, truncateAll, type TestDataSource } from "./helpers/data-source"
import { closeE2eTestApp, createE2eTestApp, type E2eTestApp } from "./helpers/e2e-app"

interface SimulatedChainState {
  height: number
  balances: Map<string, bigint> // `${address}:${token}` -> minor units
  blockDeposits: Map<number, ObservedDeposit[]>
  txFees: Map<string, bigint>
}

/**
 * Stateful in-memory blockchain simulator implementing the exact `ChainAdapter` contract
 * with full on-chain balance tracking, block scanning, fee deduction, and exact reconciliation
 * for multi-chain full-flow tests across all 7 blockchain families.
 */
class SimulatedChainAdapter implements ChainAdapter {
  readonly family
  readonly blockchain: Blockchain
  readonly capabilities: ChainCapabilities
  readonly state: SimulatedChainState = {
    height: 100,
    balances: new Map(),
    blockDeposits: new Map(),
    txFees: new Map(),
  }

  private readonly feeMinor: bigint
  private readonly actualFeeMinor: bigint

  constructor(params: {
    blockchain: Blockchain
    capabilities: ChainCapabilities
    estimatedFeeMinor: bigint
    actualFeeMinor: bigint
  }) {
    this.blockchain = params.blockchain
    this.family = BlockchainFamily[params.blockchain]
    this.capabilities = params.capabilities
    this.feeMinor = params.estimatedFeeMinor
    this.actualFeeMinor = params.actualFeeMinor
  }

  reset(): void {
    this.state.height = 100
    this.state.balances.clear()
    this.state.blockDeposits.clear()
    this.state.txFees.clear()
  }

  private balKey(address: string, token: Token): string {
    return `${address}:${token}`
  }

  creditOnChain(address: string, token: Token, amountMinor: bigint, memo: string | null = null): string {
    this.state.height += 1
    const txid = crypto
      .createHash("sha256")
      .update(`${this.blockchain}:${this.state.height}:${address}:${amountMinor}`)
      .digest("hex")
    const prev = this.state.balances.get(this.balKey(address, token)) ?? 0n
    this.state.balances.set(this.balKey(address, token), prev + amountMinor)

    const deposit: ObservedDeposit = {
      blockchain: this.blockchain,
      txid,
      transferIndex: 0,
      token,
      contract: TokenService.getContractAddress(token, this.blockchain),
      from: `${this.blockchain}_sender`,
      to: address,
      memo,
      amountMinor,
      blockNumber: this.state.height,
      ...(this.family === "utxo"
        ? {
            utxoData: [
              { txid, vout: 0, valueMinor: amountMinor.toString(), scriptPubKeyHex: "0014" + "00".repeat(20) },
            ],
          }
        : {}),
    }

    const list = this.state.blockDeposits.get(this.state.height) ?? []
    list.push(deposit)
    this.state.blockDeposits.set(this.state.height, list)
    return txid
  }

  deriveAddress(input: DeriveAddressInput): Promise<DerivedAddress> {
    const hash = crypto
      .createHash("sha256")
      .update(`${this.blockchain}:${input.seedHex}:${input.derivationIndex}`)
      .digest("hex")
    const address =
      this.family === "evm"
        ? `0x${hash.slice(0, 40)}`
        : this.family === "tron"
          ? `T${hash.slice(0, 33)}`
          : this.family === "ripple"
            ? `r${hash.slice(0, 32)}`
            : `${this.blockchain}_${hash.slice(0, 32)}`
    return Promise.resolve({
      address,
      derivationPath: `m/44'/0'/0'/0/${input.derivationIndex}`,
      memo: this.capabilities.requiresMemo ? input.memo : null,
    })
  }

  validateAddress(address: string): boolean {
    return address.length >= 10
  }

  getHeight(): Promise<number> {
    return Promise.resolve(this.state.height)
  }

  scanRange(fromHeight: number, toHeight: number, watchSet: WatchSet): Promise<ObservedDeposit[]> {
    const found: ObservedDeposit[] = []
    for (let h = fromHeight; h <= toHeight; h++) {
      for (const dep of this.state.blockDeposits.get(h) ?? []) {
        if (!watchSet.addresses.has(dep.to)) continue
        if (this.capabilities.requiresMemo && dep.memo && !watchSet.memos?.has(dep.memo)) continue
        found.push(dep)
      }
    }
    return Promise.resolve(found)
  }

  checkTransaction(txid: string): Promise<TxConfirmationStatus> {
    return Promise.resolve({
      state: "confirmed",
      confirmations: 10,
      blockNumber: this.state.height,
      actualFeeMinor: this.state.txFees.get(txid) ?? this.actualFeeMinor,
    })
  }

  estimateFee(): Promise<FeeEstimate> {
    return Promise.resolve({
      feeMinor: this.feeMinor,
      feeToken: TokenService.getNativeToken(this.blockchain),
    })
  }

  buildAndSignTransfer(request: SignedTransferRequest): Promise<BuiltTransfer> {
    const nativeToken = TokenService.getNativeToken(this.blockchain)
    const tokenBal = this.state.balances.get(this.balKey(request.from, request.token)) ?? 0n
    const nativeBal = this.state.balances.get(this.balKey(request.from, nativeToken)) ?? 0n

    if (request.token === nativeToken) {
      if (tokenBal < request.amountMinor + this.actualFeeMinor) {
        throw new Error(`Insufficient simulated native balance on ${this.blockchain}`)
      }
    } else {
      if (tokenBal < request.amountMinor) {
        throw new Error(`Insufficient simulated token balance (${request.token}) on ${this.blockchain}`)
      }
      if (nativeBal < this.actualFeeMinor) {
        throw new Error(`Insufficient simulated native gas (${nativeToken}) on ${this.blockchain} for token transfer`)
      }
    }

    const payload = JSON.stringify({
      from: request.from,
      to: request.to,
      token: request.token,
      amountMinor: request.amountMinor.toString(),
      nonce: crypto.randomUUID(),
    })
    const txid = crypto.createHash("sha256").update(payload).digest("hex")
    return Promise.resolve({ txid, rawTx: payload, feeMinor: this.feeMinor })
  }

  broadcast(rawTx: string): Promise<{ readonly txid: string }> {
    const txid = crypto.createHash("sha256").update(rawTx).digest("hex")
    const parsed = JSON.parse(rawTx) as { from: string; to: string; token: Token; amountMinor: string }
    const amount = BigInt(parsed.amountMinor)
    const nativeToken = TokenService.getNativeToken(this.blockchain)

    // Deduct token + native gas fee, credit recipient
    const fromTokenBal = this.state.balances.get(this.balKey(parsed.from, parsed.token)) ?? 0n
    this.state.balances.set(this.balKey(parsed.from, parsed.token), fromTokenBal - amount)

    const fromNativeBal = this.state.balances.get(this.balKey(parsed.from, nativeToken)) ?? 0n
    this.state.balances.set(this.balKey(parsed.from, nativeToken), fromNativeBal - this.actualFeeMinor)

    const toTokenBal = this.state.balances.get(this.balKey(parsed.to, parsed.token)) ?? 0n
    this.state.balances.set(this.balKey(parsed.to, parsed.token), toTokenBal + amount)

    this.state.txFees.set(txid, this.actualFeeMinor)
    this.state.height += 1
    return Promise.resolve({ txid })
  }

  getBalance(address: string, token: Token): Promise<bigint> {
    return Promise.resolve(this.state.balances.get(this.balKey(address, token)) ?? 0n)
  }
}

function basicAuthHeader(id: string, secret: string): string {
  return `Basic ${Buffer.from(`${id}:${secret}`, "utf8").toString("base64")}`
}

describe("Multi-Chain & Multi-Currency Full Payment Flow across All 7 Blockchain Families (E2E)", () => {
  let testApp: E2eTestApp
  let dataSource: TestDataSource
  let webhookServer: http.Server
  let webhookUrl: string
  let receivedWebhooks: Array<{ rawBody: Buffer; signature: string | undefined }> = []

  let registry: ChainAdapterRegistry
  let projectsService: ProjectsService
  let blockIndexer: BlockIndexerService
  let depositsService: DepositsService
  let forwardingService: ForwardingService
  let energyFundingService: EnergyFundingService
  let withdrawalsService: WithdrawalsService
  let webhooksService: WebhooksService
  let ledgerService: LedgerService

  let adapters: Map<Blockchain, SimulatedChainAdapter>
  let userId: bigint
  let projectId: string
  let projectSecret: string

  beforeAll(async () => {
    webhookServer = http.createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on("data", (chunk: Buffer) => chunks.push(chunk))
      req.on("end", () => {
        receivedWebhooks.push({
          rawBody: Buffer.concat(chunks),
          signature: req.headers[WEBHOOK_SIGNATURE_HEADER.toLowerCase()] as string | undefined,
        })
        res.writeHead(200)
        res.end("ok")
      })
    })
    await new Promise<void>((resolve) => webhookServer.listen(0, "127.0.0.1", () => resolve()))
    const { port } = webhookServer.address() as AddressInfo
    webhookUrl = `http://127.0.0.1:${port}/webhook`

    const workerId = `multichain_${process.env.VITEST_WORKER_ID ?? "1"}`
    testApp = await createE2eTestApp(workerId)
    dataSource = await createTestDataSource({ workerId })

    registry = testApp.app.get(ChainAdapterRegistry)
    projectsService = testApp.app.get(ProjectsService)
    blockIndexer = testApp.app.get(BlockIndexerService)
    depositsService = testApp.app.get(DepositsService)
    forwardingService = testApp.app.get(ForwardingService)
    energyFundingService = testApp.app.get(EnergyFundingService)
    withdrawalsService = testApp.app.get(WithdrawalsService)
    webhooksService = testApp.app.get(WebhooksService)
    ledgerService = testApp.app.get(LedgerService)

    adapters = new Map<Blockchain, SimulatedChainAdapter>([
      [
        Blockchain.Polygon,
        new SimulatedChainAdapter({
          blockchain: Blockchain.Polygon,
          capabilities: {
            supportsTokens: true,
            requiresMemo: false,
            requiresEnergyFunding: true,
            feeAccounting: "conservative_buffer",
          },
          estimatedFeeMinor: 50_000_000_000_000_000n, // 0.05 POL
          actualFeeMinor: 35_000_000_000_000_000n, // 0.035 POL (refunds 0.015 POL)
        }),
      ],
      [
        Blockchain.Tron,
        new SimulatedChainAdapter({
          blockchain: Blockchain.Tron,
          capabilities: {
            supportsTokens: true,
            requiresMemo: false,
            requiresEnergyFunding: true,
            feeAccounting: "exact",
          },
          estimatedFeeMinor: 30_000_000n, // 30 TRX
          actualFeeMinor: 24_000_000n, // 24 TRX
        }),
      ],
      [
        Blockchain.Solana,
        new SimulatedChainAdapter({
          blockchain: Blockchain.Solana,
          capabilities: {
            supportsTokens: true,
            requiresMemo: false,
            requiresEnergyFunding: true,
            feeAccounting: "exact",
          },
          estimatedFeeMinor: 5_000n,
          actualFeeMinor: 5_000n,
        }),
      ],
      [
        Blockchain.Litecoin,
        new SimulatedChainAdapter({
          blockchain: Blockchain.Litecoin,
          capabilities: {
            supportsTokens: false,
            requiresMemo: false,
            requiresEnergyFunding: false,
            feeAccounting: "conservative_buffer",
          },
          estimatedFeeMinor: 2_500n,
          actualFeeMinor: 2_200n,
        }),
      ],
      [
        Blockchain.TON,
        new SimulatedChainAdapter({
          blockchain: Blockchain.TON,
          capabilities: {
            supportsTokens: true,
            requiresMemo: true,
            requiresEnergyFunding: false,
            feeAccounting: "exact",
          },
          estimatedFeeMinor: 10_000_000n, // 0.01 TON
          actualFeeMinor: 8_000_000n,
        }),
      ],
      [
        Blockchain.Ripple,
        new SimulatedChainAdapter({
          blockchain: Blockchain.Ripple,
          capabilities: {
            supportsTokens: false,
            requiresMemo: true,
            requiresEnergyFunding: false,
            feeAccounting: "exact",
            minAccountReserveMinor: 1_000_000n, // 1 XRP base account reserve
          },
          estimatedFeeMinor: 12n, // 12 drops
          actualFeeMinor: 12n,
        }),
      ],
      [
        Blockchain.Monero,
        new SimulatedChainAdapter({
          blockchain: Blockchain.Monero,
          capabilities: {
            supportsTokens: false,
            requiresMemo: false,
            requiresEnergyFunding: false,
            feeAccounting: "exact",
          },
          estimatedFeeMinor: 20_000_000n, // 0.00002 XMR
          actualFeeMinor: 18_000_000n,
        }),
      ],
    ])

    for (const adapter of adapters.values()) {
      registry.register(adapter)
    }
  }, 30_000)

  beforeEach(async () => {
    receivedWebhooks = []
    await truncateAll(dataSource)
    for (const adapter of adapters.values()) {
      adapter.reset()
    }

    const [user] = await testApp.database
      .insert(users)
      .values({ email: "multichain@0xpay.test", passwordHash: "hash", role: Role.Normal })
      .returning()
    userId = user.id

    const project = await projectsService.create({
      userId,
      name: "Global Multi-Chain Merchant",
      invoice: { tolerancePercent: 1, minPriceInUsd: 5 },
      webhook: {
        [WebhookType.Invoice]: {
          url: webhookUrl,
          events: [InvoiceEvent.Paid, InvoiceEvent.OverPaid],
        },
      },
    })
    projectId = project.id
    projectSecret = project.secret
  })

  afterAll(async () => {
    await closeE2eTestApp(testApp)
    await dataSource?.destroy()
    await new Promise<void>((resolve) => webhookServer.close(() => resolve()))
  })

  it("executes full Energy Funding -> Auto-Sweep -> Reconciliation for non-native tokens (TRON TRC-20 USDT, Polygon ERC-20 USDC, Solana SPL USDC)", async () => {
    const tokenCases: Array<{
      blockchain: Blockchain
      token: Token
      nativeToken: Token
      gasSeedAmount: string
      invoiceUsd: string
      vaultRecipient: string
    }> = [
      {
        blockchain: Blockchain.Tron,
        token: Token.USDT,
        nativeToken: Token.TRX,
        gasSeedAmount: "500", // 500 TRX gas tank
        invoiceUsd: "200",
        vaultRecipient: "T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb",
      },
      {
        blockchain: Blockchain.Polygon,
        token: Token.USDC,
        nativeToken: Token.POL,
        gasSeedAmount: "10", // 10 POL gas tank
        invoiceUsd: "150",
        vaultRecipient: "0x000000000000000000000000000000000000beef",
      },
      {
        blockchain: Blockchain.Solana,
        token: Token.USDC,
        nativeToken: Token.SOL,
        gasSeedAmount: "1", // 1 SOL gas tank
        invoiceUsd: "120",
        vaultRecipient: "solana_vault_destination_pubkey",
      },
    ]

    for (const tc of tokenCases) {
      const adapter = adapters.get(tc.blockchain)!

      // 1. Allocate Gas Tank wallet & seed it with native token (TRX / POL / SOL)
      const gasChargeRes = await fetch(`${testApp.url}/api/charge/create`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: basicAuthHeader(projectId, projectSecret),
        },
        body: JSON.stringify({ reference: `${tc.blockchain}-gas-tank`, blockchains: [tc.blockchain] }),
      })
      const gasCharge = (await gasChargeRes.json()) as ChargeResponse
      const mainGasAddress = gasCharge.addresses[tc.blockchain]!
      const [mainWalletRow] = await testApp.database
        .select()
        .from(chargeWallets)
        .where(eq(chargeWallets.address, mainGasAddress))

      const gasSeedMinor = TokenService.toMinorUnits(tc.gasSeedAmount, {
        token: tc.nativeToken,
        blockchain: tc.blockchain,
      })
      const gasTxid = adapter.creditOnChain(mainGasAddress, tc.nativeToken, gasSeedMinor)
      await blockIndexer.scanChainOnce(tc.blockchain, { startFromHeight: adapter.state.height })
      const [gasDep] = await testApp.database.select().from(deposits).where(eq(deposits.txid, gasTxid))
      expect(await depositsService.checkAndAdvanceDeposit(gasDep.id)).toBe(DepositStatus.Confirmed)

      // 2. Create non-native token invoice & deposit tokens on-chain (deposit wallet has 0 native gas!)
      const invRes = await fetch(`${testApp.url}/api/invoice/create`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: basicAuthHeader(projectId, projectSecret),
        },
        body: JSON.stringify({
          blockchain: tc.blockchain,
          token: tc.token,
          price: { amount: tc.invoiceUsd, currency: FiatCurrency.USD },
          reference: `${tc.blockchain}-${tc.token}-order`,
        }),
      })
      expect(invRes.status).toBe(200)
      const invoice = (await invRes.json()) as InvoiceResponse
      const depositWalletId = BigInt(invoice.walletId)
      const tokenAmountMinor = TokenService.toMinorUnits(invoice.pricing.crypto.amount, {
        token: tc.token,
        blockchain: tc.blockchain,
      })

      const tokenTxid = adapter.creditOnChain(invoice.address, tc.token, tokenAmountMinor)
      await blockIndexer.scanChainOnce(tc.blockchain, { startFromHeight: adapter.state.height })
      const [tokenDep] = await testApp.database.select().from(deposits).where(eq(deposits.txid, tokenTxid))
      expect(await depositsService.checkAndAdvanceDeposit(tokenDep.id)).toBe(DepositStatus.Confirmed)

      // 3. Evaluate forwarding thresholds & trigger Energy Funding with automatic sweep
      const evalResult = forwardingService.evaluate({
        wallets: [{ walletId: depositWalletId, balanceMinor: tokenAmountMinor }],
        blockchain: tc.blockchain,
        token: tc.token,
        minWalletBalanceInUsd: "50",
        minTotalBalanceInUsd: "100",
      })
      expect(evalResult.triggered).toBe(true)

      const feeEst = await adapter.estimateFee()

      const plan = await energyFundingService.planDeltaTopUp({
        userId,
        mainWalletId: mainWalletRow.id,
        blockchain: tc.blockchain,
        token: tc.token,
        targetWalletIds: evalResult.eligibleWalletIds,
        requiredNativeGasMinor: feeEst.feeMinor,
        recipient: tc.vaultRecipient,
        minWalletBalanceInUsd: "50",
        startWithdrawalProcess: true,
      })
      expect(plan.transferIds).toHaveLength(1)

      // Step 1: broadcast native gas top-up (TRX / POL / SOL)
      const f1 = await energyFundingService.executeFundingStep(plan.transferIds[0])
      expect(f1.status).toBe(TransferExecutionStatus.Broadcasted)

      // Step 2: confirm native gas top-up -> ledger energy_fund -> auto-create token sweep!
      const f2 = await energyFundingService.executeFundingStep(plan.transferIds[0])
      expect(f2.status).toBe(TransferExecutionStatus.Completed)
      expect(f2.sweepTransferIds).toHaveLength(1)

      // Step 3: execute token sweep (TRC-20 USDT / Polygon USDC / SPL USDC -> vault)
      const sweepId = f2.sweepTransferIds![0]
      expect(await withdrawalsService.executeSweepStep(sweepId)).toBe(TransferExecutionStatus.Broadcasted)
      expect(await withdrawalsService.executeSweepStep(sweepId)).toBe(TransferExecutionStatus.Completed)

      // Exact multi-asset reconciliation for BOTH token and native gas!
      expect(await adapter.getBalance(tc.vaultRecipient, tc.token)).toBe(tokenAmountMinor)
      expect(await adapter.getBalance(invoice.address, tc.token)).toBe(0n)
      expect(
        await ledgerService.getWalletBalanceMinor(testApp.database, {
          walletId: depositWalletId,
          blockchain: tc.blockchain,
          token: tc.token,
        }),
      ).toBe(0n)

      expect(
        await ledgerService.getWalletBalanceMinor(testApp.database, {
          walletId: depositWalletId,
          blockchain: tc.blockchain,
          token: tc.nativeToken,
        }),
      ).toBe(await adapter.getBalance(invoice.address, tc.nativeToken))

      expect(
        await ledgerService.getWalletBalanceMinor(testApp.database, {
          walletId: mainWalletRow.id,
          blockchain: tc.blockchain,
          token: tc.nativeToken,
        }),
      ).toBe(await adapter.getBalance(mainGasAddress, tc.nativeToken))
    }

    const integrity = await ledgerService.auditIntegrity()
    expect(integrity.ok).toBe(true)
  }, 30_000)

  it("executes full Invoice -> Deposit -> Webhook (HMAC) -> Sweep -> Reconciliation across UTXO (LTC), TON (memo), Ripple (DestinationTag + 1 XRP reserve), and Monero (XMR)", async () => {
    const nativeCases: Array<{
      blockchain: Blockchain
      token: Token
      usdAmount: string
      recipient: string
    }> = [
      {
        blockchain: Blockchain.Litecoin,
        token: Token.LTC,
        usdAmount: "200",
        recipient: "ltc1qvaultrecipient00000000000000000000",
      },
      {
        blockchain: Blockchain.TON,
        token: Token.GRAM,
        usdAmount: "100",
        recipient: "UQtonVaultRecipientAddress000000000000000",
      },
      {
        blockchain: Blockchain.Ripple,
        token: Token.XRP,
        usdAmount: "110",
        recipient: "rRippleVaultRecipientAddress000000000",
      },
      {
        blockchain: Blockchain.Monero,
        token: Token.XMR,
        usdAmount: "400",
        recipient: "44Affq5kSiGBoZ4NMDwYtN18obc8AemS33DBLWs3H7otXft3XjrpDtQGv7SqSsaBYBb98uNbr2VBBEt7f2wfn3RVGQBEP3A",
      },
    ]

    for (const nc of nativeCases) {
      const adapter = adapters.get(nc.blockchain)!

      // 1. Create Invoice
      const invRes = await fetch(`${testApp.url}/api/invoice/create`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: basicAuthHeader(projectId, projectSecret),
        },
        body: JSON.stringify({
          blockchain: nc.blockchain,
          token: nc.token,
          price: { amount: nc.usdAmount, currency: FiatCurrency.USD },
          reference: `${nc.blockchain}-order`,
        }),
      })
      expect(invRes.status).toBe(200)
      const invoice = (await invRes.json()) as InvoiceResponse
      const depositWalletId = BigInt(invoice.walletId)

      if (adapter.capabilities.requiresMemo) {
        expect(invoice.meta.memo).toBeTruthy()
      }

      // 2. Credit deposit on-chain (including required memo/DestinationTag for TON & Ripple!)
      const depositMinor = TokenService.toMinorUnits(invoice.pricing.crypto.amount, {
        token: nc.token,
        blockchain: nc.blockchain,
      })
      const txid = adapter.creditOnChain(invoice.address, nc.token, depositMinor, invoice.meta.memo)
      await blockIndexer.scanChainOnce(nc.blockchain, { startFromHeight: adapter.state.height })

      const [depRow] = await testApp.database.select().from(deposits).where(eq(deposits.txid, txid))
      expect(depRow).toBeDefined()
      expect(await depositsService.checkAndAdvanceDeposit(depRow.id)).toBe(DepositStatus.Confirmed)

      const retrieved = (await (
        await fetch(`${testApp.url}/api/invoice/retrieve?id=${invoice.id}`)
      ).json()) as InvoiceResponse
      expect(retrieved.status).toBe(ChargeInvoiceStatus.Paid)

      // 3. Deliver queued webhook and verify HMAC-SHA256 signature
      const pendingWebhooks = await testApp.database
        .select()
        .from(webhooks)
        .where(eq(webhooks.status, WebhookStatus.Pending))
      for (const wh of pendingWebhooks) {
        await webhooksService.deliverOne(wh.id)
      }

      // 4. Sweep wallet via WithdrawalsService (respecting minAccountReserveMinor for XRPL)
      const sweep = await withdrawalsService.createSweep({
        userId,
        blockchain: nc.blockchain,
        token: nc.token,
        recipient: nc.recipient,
        walletIds: [depositWalletId],
      })
      expect(sweep.transferIds).toHaveLength(1)
      expect(await withdrawalsService.executeSweepStep(sweep.transferIds[0])).toBe(TransferExecutionStatus.Broadcasted)
      expect(await withdrawalsService.executeSweepStep(sweep.transferIds[0])).toBe(TransferExecutionStatus.Completed)
      expect(await adapter.getBalance(nc.recipient, nc.token)).toBeGreaterThan(0n)

      // 5. Exact per-wallet Ledger === on-chain balance check (XRPL keeps >= 1 XRP reserve)
      const ledgerBal = await ledgerService.getWalletBalanceMinor(testApp.database, {
        walletId: depositWalletId,
        blockchain: nc.blockchain,
        token: nc.token,
      })
      const onChainBal = await adapter.getBalance(invoice.address, nc.token)
      expect(ledgerBal).toBe(onChainBal)
      if (nc.blockchain === Blockchain.Ripple) {
        expect(onChainBal).toBeGreaterThanOrEqual(1_000_000n)
      }
    }

    // Verify all 4 webhooks delivered with valid HMAC-SHA256 signature
    expect(receivedWebhooks).toHaveLength(4)
    for (const wh of receivedWebhooks) {
      expect(wh.signature).toBeDefined()
      expect(verifyWebhookSignature(wh.rawBody, wh.signature, projectSecret)).toBe(true)
    }

    // Verify global Double-Entry Ledger integrity across all 7 families & all assets!
    const integrity = await ledgerService.auditIntegrity()
    expect(integrity.ok).toBe(true)
    expect(integrity.unbalancedTransactions).toHaveLength(0)
    expect(integrity.balanceMismatches).toHaveLength(0)
    expect(integrity.negativeViolations).toHaveLength(0)
  }, 30_000)
})
