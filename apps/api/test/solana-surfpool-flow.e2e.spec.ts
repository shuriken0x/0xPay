import { ChainAdapterRegistry, SolanaAdapter } from "@chains"
import { Blockchain, FiatCurrency, Token, TokenService } from "@share"
import { charges, chargeWallets, deposits, energyFundingTransfers, users, withdrawalTransfers } from "@share/db/schema"
import { ChargeInvoiceStatus, DepositStatus, Role, TransferExecutionStatus } from "@share/entities"
import type { ChargeResponse, InvoiceResponse } from "@share/schemas"
import { createMint, getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token"
import { Connection, Keypair, PublicKey } from "@solana/web3.js"
import { eq } from "drizzle-orm"
import { spawn, type ChildProcess } from "node:child_process"
import net from "node:net"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { BlockIndexerService, DepositsService } from "../src/modules/deposits"
import { LedgerService } from "../src/modules/ledger"
import { ProjectsService } from "../src/modules/projects"
import { EnergyFundingService, WithdrawalsService } from "../src/modules/treasury"
import { createTestDataSource, truncateAll, type TestDataSource } from "./helpers/data-source"
import { closeE2eTestApp, createE2eTestApp, type E2eTestApp } from "./helpers/e2e-app"

// Valid deterministic Solana system-owned recipient public key (Keypair.generate() base58)
const EXTERNAL_SOL_RECIPIENT = "11111111111111111111111111111111"

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address()
      server.close((err) => {
        if (err || !addr || typeof addr === "string") {
          reject(err ?? new Error("Failed to allocate port"))
          return
        }
        resolve(addr.port)
      })
    })
  })
}

async function solanaRpc<T>(rpcUrl: string, method: string, params: unknown[] = []): Promise<T> {
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  })
  const body = (await res.json()) as { result?: T; error?: { message: string } }
  if (body.error) {
    throw new Error(`Surfpool RPC error (${method}): ${body.error.message}`)
  }
  return body.result as T
}

async function waitForSurfpool(rpcUrl: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const slot = await solanaRpc<number>(rpcUrl, "getSlot", [{ commitment: "confirmed" }])
      if (typeof slot === "number" && slot >= 0) {
        return
      }
    } catch {
      // Wait for Surfpool startup
    }
    await new Promise((r) => setTimeout(r, 150))
  }
  throw new Error(`Surfpool did not become ready at ${rpcUrl}`)
}

async function waitForSignatureConfirmed(rpcUrl: string, signature: string, timeoutMs = 15_000): Promise<number> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const result = await solanaRpc<{
      value: Array<{ slot: number; confirmationStatus: string | null; err: unknown } | null>
    }>(rpcUrl, "getSignatureStatuses", [[signature], { searchTransactionHistory: true }])
    const status = result.value[0]
    if (
      status &&
      status.err === null &&
      (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized")
    ) {
      return status.slot
    }
    await new Promise((r) => setTimeout(r, 150))
  }
  throw new Error(`Solana signature ${signature} was not confirmed in time`)
}

function basicAuthHeader(id: string, secret: string): string {
  return `Basic ${Buffer.from(`${id}:${secret}`, "utf8").toString("base64")}`
}

describe("Live Solana (Surfpool) Deposit -> Signed Sweep -> Exact Lamport Reconciliation E2E", () => {
  let surfpool: ChildProcess
  let rpcUrl: string
  let wsUrl: string
  let solanaAdapter: SolanaAdapter
  let testApp: E2eTestApp
  let dataSource: TestDataSource

  let projectsService: ProjectsService
  let blockIndexer: BlockIndexerService
  let depositsService: DepositsService
  let energyFundingService: EnergyFundingService
  let withdrawalsService: WithdrawalsService
  let ledgerService: LedgerService

  let userId: bigint
  let projectId: string
  let projectSecret: string

  beforeAll(async () => {
    const rpcPort = await getFreePort()
    const wsPort = await getFreePort()
    rpcUrl = `http://127.0.0.1:${rpcPort}`
    wsUrl = `ws://127.0.0.1:${wsPort}`

    surfpool = spawn(
      "surfpool",
      [
        "start",
        "--offline",
        "--no-tui",
        "--no-studio",
        "--host",
        "127.0.0.1",
        "--port",
        String(rpcPort),
        "--ws-port",
        String(wsPort),
        "--slot-time",
        "150",
        "--airdrop-amount",
        "0",
      ],
      { stdio: "ignore" },
    )
    await waitForSurfpool(rpcUrl)

    const workerId = `sol_surfpool_${process.env.VITEST_WORKER_ID ?? "1"}`
    testApp = await createE2eTestApp(workerId)
    dataSource = await createTestDataSource({ workerId })

    solanaAdapter = new SolanaAdapter({
      rpcUrl,
      requiredConfirmations: 1,
    })
    testApp.app.get(ChainAdapterRegistry).register(solanaAdapter)

    projectsService = testApp.app.get(ProjectsService)
    blockIndexer = testApp.app.get(BlockIndexerService)
    depositsService = testApp.app.get(DepositsService)
    energyFundingService = testApp.app.get(EnergyFundingService)
    withdrawalsService = testApp.app.get(WithdrawalsService)
    ledgerService = testApp.app.get(LedgerService)
  }, 40_000)

  beforeEach(async () => {
    await truncateAll(dataSource)

    const [user] = await testApp.database
      .insert(users)
      .values({ email: "solana-merchant@0xpay.test", passwordHash: "hash", role: Role.Normal })
      .returning()
    userId = user.id

    const project = await projectsService.create({
      userId,
      name: "Solana Store",
      invoice: { tolerancePercent: 1, minPriceInUsd: 5 },
    })
    projectId = project.id
    projectSecret = project.secret
  })

  afterAll(async () => {
    await closeE2eTestApp(testApp)
    await dataSource?.destroy()
    surfpool?.kill("SIGTERM")
  })

  it("indexes a real SOL deposit on Surfpool, signs and broadcasts a SOL sweep, and reconciles exact lamports", async () => {
    // 1. Create a 180 USD invoice in SOL (1 SOL at default rate = $180)
    const invRes = await fetch(`${testApp.url}/api/invoice/create`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: basicAuthHeader(projectId, projectSecret),
      },
      body: JSON.stringify({
        blockchain: Blockchain.Solana,
        token: Token.SOL,
        price: { amount: "180", currency: FiatCurrency.USD },
        reference: "sol-order-1",
      }),
    })
    expect(invRes.status).toBe(200)
    const invoice = (await invRes.json()) as InvoiceResponse
    const depositAddress = invoice.address
    const depositWalletId = BigInt(invoice.walletId)

    expect(solanaAdapter.validateAddress(depositAddress)).toBe(true)

    // 2. Fund a customer wallet via Surfpool airdrop, then send a real signed SystemProgram.transfer (2 SOL) to invoice address
    const customerSeed = "11".repeat(32)
    const customer = await solanaAdapter.deriveAddress({
      seedHex: customerSeed,
      derivationIndex: 0,
      memo: null,
    })
    const customerFundLamports = TokenService.toMinorUnits("5", { token: Token.SOL, blockchain: Blockchain.Solana })
    const airdropSig = await solanaRpc<string>(rpcUrl, "requestAirdrop", [
      customer.address,
      Number(customerFundLamports),
    ])
    await waitForSignatureConfirmed(rpcUrl, airdropSig)

    const depositLamports = TokenService.toMinorUnits("2", { token: Token.SOL, blockchain: Blockchain.Solana })
    const builtDeposit = await solanaAdapter.buildAndSignTransfer({
      from: customer.address,
      to: depositAddress,
      token: Token.SOL,
      amountMinor: depositLamports,
      seedHex: customerSeed,
      derivationIndex: 0,
    })
    const broadcastedDeposit = await solanaAdapter.broadcast(builtDeposit.rawTx)
    const depositSlot = await waitForSignatureConfirmed(rpcUrl, broadcastedDeposit.txid)

    // Advance cursor & index the live Surfpool slot containing the real customer transfer
    await blockIndexer.scanChainOnce(Blockchain.Solana, { startFromHeight: Math.max(0, depositSlot - 1) })

    const [depositRow] = await testApp.database
      .select()
      .from(deposits)
      .where(eq(deposits.txid, broadcastedDeposit.txid))
    expect(depositRow).toBeDefined()
    expect(BigInt(depositRow.amountMinor)).toBe(depositLamports)

    const confirmStatus = await depositsService.checkAndAdvanceDeposit(depositRow.id)
    expect(confirmStatus).toBe(DepositStatus.Confirmed)

    // Invoice received 2 SOL for a 1 SOL invoice -> OverPaid
    const invAfterRes = await fetch(`${testApp.url}/api/invoice/retrieve?id=${invoice.id}`)
    const invAfter = (await invAfterRes.json()) as InvoiceResponse
    expect(invAfter.status).toBe(ChargeInvoiceStatus.OverPaid)

    // Exact lamport reconciliation after deposit
    expect(await solanaAdapter.getBalance(depositAddress, Token.SOL)).toBe(depositLamports)
    expect(
      await ledgerService.getWalletBalanceMinor(testApp.database, {
        walletId: depositWalletId,
        blockchain: Blockchain.Solana,
        token: Token.SOL,
      }),
    ).toBe(depositLamports)

    // 3. Sweep deposited SOL to a fresh cold vault address via WithdrawalsService
    const recipientChargeRes = await fetch(`${testApp.url}/api/charge/create`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: basicAuthHeader(projectId, projectSecret),
      },
      body: JSON.stringify({ reference: "sol-cold-vault", blockchains: [Blockchain.Solana] }),
    })
    const recipientCharge = (await recipientChargeRes.json()) as { addresses: { solana: string } }
    const recipientAddress = recipientCharge.addresses.solana
    expect(recipientAddress).not.toBe(EXTERNAL_SOL_RECIPIENT)

    const sweep = await withdrawalsService.createSweep({
      userId,
      blockchain: Blockchain.Solana,
      token: Token.SOL,
      recipient: recipientAddress,
      walletIds: [depositWalletId],
    })
    expect(sweep.transferIds).toHaveLength(1)

    // 4. Broadcast signed SOL sweep on Surfpool and wait for confirmation
    const step1 = await withdrawalsService.executeSweepStep(sweep.transferIds[0])
    expect(step1).toBe(TransferExecutionStatus.Broadcasted)

    const [sweepAfterBroadcast] = await testApp.database
      .select()
      .from(withdrawalTransfers)
      .where(eq(withdrawalTransfers.id, sweep.transferIds[0]))
    expect(sweepAfterBroadcast.tx?.txid).toBeTruthy()

    await waitForSignatureConfirmed(rpcUrl, sweepAfterBroadcast.tx!.txid)

    const step2 = await withdrawalsService.executeSweepStep(sweep.transferIds[0])
    expect(step2).toBe(TransferExecutionStatus.Completed)

    // 5. EXACT LAMPORT RECONCILIATION (Solana native fee accounting = exact)
    const sweptLamports = BigInt(sweepAfterBroadcast.amountMinor)
    expect(sweptLamports).toBe(depositLamports - 5_000n)
    expect(await solanaAdapter.getBalance(recipientAddress, Token.SOL)).toBe(sweptLamports)

    const [depositWallet] = await testApp.database
      .select()
      .from(chargeWallets)
      .where(eq(chargeWallets.id, depositWalletId))
    expect(depositWallet.address).toBe(depositAddress)

    const onChainRemaining = await solanaAdapter.getBalance(depositAddress, Token.SOL)
    const ledgerRemaining = await ledgerService.getWalletBalanceMinor(testApp.database, {
      walletId: depositWalletId,
      blockchain: Blockchain.Solana,
      token: Token.SOL,
    })
    expect(ledgerRemaining).toBe(onChainRemaining)
    expect(onChainRemaining).toBe(0n)

    const integrity = await ledgerService.auditIntegrity()
    expect(integrity.ok).toBe(true)
    expect(integrity.unbalancedTransactions).toHaveLength(0)
    expect(integrity.balanceMismatches).toHaveLength(0)
    expect(integrity.negativeViolations).toHaveLength(0)
  }, 45_000)

  it("executes live Surfpool SPL (USDC) deposit -> Energy Funding -> SPL sweep creating fresh recipient ATA -> exact lamport & token reconciliation", async () => {
    const connection = new Connection(rpcUrl, { commitment: "confirmed", wsEndpoint: wsUrl })

    // 1. Create a real SPL USDC mint on live Surfpool
    const mintAuthority = Keypair.generate()
    const authAirdrop = await solanaRpc<string>(rpcUrl, "requestAirdrop", [
      mintAuthority.publicKey.toBase58(),
      Number(TokenService.toMinorUnits("5", { token: Token.SOL, blockchain: Blockchain.Solana })),
    ])
    await waitForSignatureConfirmed(rpcUrl, authAirdrop)

    const usdcMint = await createMint(connection, mintAuthority, mintAuthority.publicKey, null, 6)
    const splAdapter = new SolanaAdapter({
      rpcUrl,
      requiredConfirmations: 1,
      tokenMints: { [Token.USDC]: usdcMint.toBase58() },
    })
    // Swap registry adapter for Solana to include our freshly created local Surfpool SPL mint
    const registry = testApp.app.get(ChainAdapterRegistry)
    ;(registry as unknown as { adapters: Map<Blockchain, unknown> }).adapters.set(Blockchain.Solana, splAdapter)

    // 2. Create 3 wallets: main gas tank, SPL deposit wallet, and brand-new cold vault (NO ATA yet!)
    const createSolWallet = async (reference: string) => {
      const res = await fetch(`${testApp.url}/api/charge/create`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: basicAuthHeader(projectId, projectSecret),
        },
        body: JSON.stringify({ reference, blockchains: [Blockchain.Solana] }),
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as ChargeResponse
      const [wallet] = await testApp.database.select().from(chargeWallets).where(eq(chargeWallets.chargeId, body.id))
      return { chargeId: body.id, walletId: wallet.id, address: wallet.address! }
    }

    const [mainW, depositW, coldVaultW] = await Promise.all([
      createSolWallet("sol-spl-gas-tank"),
      createSolWallet("sol-spl-deposit"),
      createSolWallet("sol-spl-cold-vault"),
    ])
    await testApp.database.update(charges).set({ special: true }).where(eq(charges.id, mainW.chargeId))

    // 3. Fund mainWallet with 1 SOL via signed transfer and confirm into Ledger
    const customerSeed = "44".repeat(32)
    const customer = await splAdapter.deriveAddress({ seedHex: customerSeed, derivationIndex: 0 })
    const custAirdrop = await solanaRpc<string>(rpcUrl, "requestAirdrop", [
      customer.address,
      Number(TokenService.toMinorUnits("3", { token: Token.SOL, blockchain: Blockchain.Solana })),
    ])
    await waitForSignatureConfirmed(rpcUrl, custAirdrop)

    const gasTankLamports = TokenService.toMinorUnits("1", { token: Token.SOL, blockchain: Blockchain.Solana })
    const gasFundBuilt = await splAdapter.buildAndSignTransfer({
      from: customer.address,
      to: mainW.address,
      token: Token.SOL,
      amountMinor: gasTankLamports,
      seedHex: customerSeed,
      derivationIndex: 0,
    })
    const gasFundBc = await splAdapter.broadcast(gasFundBuilt.rawTx)
    const gasFundSlot = await waitForSignatureConfirmed(rpcUrl, gasFundBc.txid)
    await blockIndexer.scanChainOnce(Blockchain.Solana, { startFromHeight: Math.max(0, gasFundSlot - 1) })
    const [gasDep] = await testApp.database.select().from(deposits).where(eq(deposits.txid, gasFundBc.txid))
    expect(await depositsService.checkAndAdvanceDeposit(gasDep.id)).toBe(DepositStatus.Confirmed)

    // 4. Mint 250 USDC (250_000_000 minor units) directly to depositW's ATA and index/confirm it
    const depositUsdcMinor = 250_000_000n
    const depositAta = await getOrCreateAssociatedTokenAccount(
      connection,
      mintAuthority,
      usdcMint,
      new PublicKey(depositW.address),
    )
    const mintSig = await mintTo(
      connection,
      mintAuthority,
      usdcMint,
      depositAta.address,
      mintAuthority,
      depositUsdcMinor,
    )
    const mintSlot = await waitForSignatureConfirmed(rpcUrl, mintSig)

    await blockIndexer.scanChainOnce(Blockchain.Solana, { startFromHeight: Math.max(0, mintSlot - 1) })
    const [usdcDep] = await testApp.database.select().from(deposits).where(eq(deposits.txid, mintSig))
    expect(usdcDep).toBeDefined()
    expect(usdcDep.token).toBe(Token.USDC)
    expect(BigInt(usdcDep.amountMinor)).toBe(depositUsdcMinor)
    expect(await depositsService.checkAndAdvanceDeposit(usdcDep.id)).toBe(DepositStatus.Confirmed)

    // 5. Estimate SPL sweep fee to brand-new coldVaultW (MUST include ~2,039,280 lamports ATA rent + 5,000 fee)
    const feeEst = await splAdapter.estimateFee({
      from: depositW.address,
      to: coldVaultW.address,
      token: Token.USDC,
      amountMinor: depositUsdcMinor,
    })
    expect(feeEst.feeMinor).toBe(2_044_280n)

    // 6. Energy Funding tops up depositW with exact needed SOL (plus buffer), then auto-starts SPL sweep!
    const plan = await energyFundingService.planDeltaTopUp({
      userId,
      mainWalletId: mainW.walletId,
      blockchain: Blockchain.Solana,
      token: Token.USDC,
      targetWalletIds: [depositW.walletId],
      requiredNativeGasMinor: feeEst.feeMinor + 1_000_000n,
      recipient: coldVaultW.address,
      minWalletBalanceInUsd: "1",
      startWithdrawalProcess: true,
    })
    expect(plan.transferIds).toHaveLength(1)

    const fundStep1 = await energyFundingService.executeFundingStep(plan.transferIds[0])
    expect(fundStep1.status).toBe(TransferExecutionStatus.Broadcasted)

    const [fundTxRow] = await testApp.database
      .select()
      .from(energyFundingTransfers)
      .where(eq(energyFundingTransfers.id, plan.transferIds[0]))
    await waitForSignatureConfirmed(rpcUrl, fundTxRow.tx!.txid)

    const fundStep2 = await energyFundingService.executeFundingStep(plan.transferIds[0])
    expect(fundStep2.status).toBe(TransferExecutionStatus.Completed)
    expect(fundStep2.sweepTransferIds).toHaveLength(1)

    // 7. Execute SPL sweep -> atomically creates coldVaultW's ATA AND transfers 250 USDC!
    const sweepId = fundStep2.sweepTransferIds![0]
    expect(await withdrawalsService.executeSweepStep(sweepId)).toBe(TransferExecutionStatus.Broadcasted)

    const [sweepTxRow] = await testApp.database
      .select()
      .from(withdrawalTransfers)
      .where(eq(withdrawalTransfers.id, sweepId))
    await waitForSignatureConfirmed(rpcUrl, sweepTxRow.tx!.txid)

    expect(await withdrawalsService.executeSweepStep(sweepId)).toBe(TransferExecutionStatus.Completed)

    // 8. EXACT RECONCILIATION on BOTH SPL USDC AND Native SOL (ATA creation rent accounted to exact lamport!)
    expect(await splAdapter.getBalance(coldVaultW.address, Token.USDC)).toBe(depositUsdcMinor)
    expect(await splAdapter.getBalance(depositW.address, Token.USDC)).toBe(0n)

    const depositOnChainSol = await splAdapter.getBalance(depositW.address, Token.SOL)
    const depositLedgerSol = await ledgerService.getWalletBalanceMinor(testApp.database, {
      walletId: depositW.walletId,
      blockchain: Blockchain.Solana,
      token: Token.SOL,
    })
    expect(depositLedgerSol).toBe(depositOnChainSol)
    expect(depositOnChainSol).toBe(1_000_000n) // Exactly the 0.001 SOL leftover buffer!

    const mainOnChainSol = await splAdapter.getBalance(mainW.address, Token.SOL)
    const mainLedgerSol = await ledgerService.getWalletBalanceMinor(testApp.database, {
      walletId: mainW.walletId,
      blockchain: Blockchain.Solana,
      token: Token.SOL,
    })
    expect(mainLedgerSol).toBe(mainOnChainSol)

    expect((await ledgerService.auditIntegrity()).ok).toBe(true)
  }, 45_000)
})
