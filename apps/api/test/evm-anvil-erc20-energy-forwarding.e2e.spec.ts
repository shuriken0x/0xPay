import { ChainAdapterRegistry, EvmAdapter } from "@chains"
import { Blockchain, FiatCurrency, Token, TokenService } from "@share"
import { charges, chargeWallets, deposits, energyFundings, users, withdrawalTransfers } from "@share/db/schema"
import {
  ChargeInvoiceStatus,
  ChargeType,
  DepositStatus,
  InvoiceEvent,
  Role,
  TransferExecutionStatus,
  TransferStage,
  WebhookType,
} from "@share/entities"
import type { ChargeResponse, InvoiceResponse } from "@share/schemas"
import { eq } from "drizzle-orm"
import { spawn, type ChildProcess } from "node:child_process"
import net from "node:net"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { BlockIndexerService, DepositsService } from "../src/modules/deposits"
import { LedgerService } from "../src/modules/ledger"
import { ProjectsService } from "../src/modules/projects"
import { EnergyFundingService, ForwardingService, WithdrawalsService } from "../src/modules/treasury"
import { createTestDataSource, truncateAll, type TestDataSource } from "./helpers/data-source"
import { closeE2eTestApp, createE2eTestApp, type E2eTestApp } from "./helpers/e2e-app"

const ANVIL_ACCOUNT_0 = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266"
const COLD_VAULT = "0x000000000000000000000000000000000000c01d"
const USDT_CONTRACT = TokenService.getContractAddress(Token.USDT, Blockchain.Ethereum)!

const ERC20_TRANSFER_TOPIC = "ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"

function pad32Address(address: string): string {
  return `0x${address.replace(/^0x/i, "").toLowerCase().padStart(64, "0")}`
}

function pad32Uint(value: bigint): string {
  return `0x${value.toString(16).padStart(64, "0")}`
}

function encodeErc20Transfer(to: string, amount: bigint): string {
  return `0xa9059cbb${to.replace(/^0x/i, "").toLowerCase().padStart(64, "0")}${amount.toString(16).padStart(64, "0")}`
}

/**
 * Assembles a minimal standards-compliant ERC-20 EVM runtime bytecode supporting:
 * - `balanceOf(address)` (0x70a08231) reading `storage[address]`
 * - `transfer(address,uint256)` (0xa9059cbb) checking balance, updating `storage[caller]` and `storage[to]`,
 *   emitting `Transfer(address indexed from, address indexed to, uint256 value)` via LOG3, and returning `true`.
 */
function buildMinimalErc20RuntimeBytecode(): string {
  type Item = number | { label: string } | { push2: string } | { push4: string } | { push32: string }

  const items: Item[] = [
    // selector = shr(224, calldataload(0))
    0x60,
    0x00, // PUSH1 0
    0x35, // CALLDATALOAD
    0x60,
    0xe0, // PUSH1 224
    0x1c, // SHR
    // if (selector == balanceOf) goto balanceOf
    0x80, // DUP1
    { push4: "70a08231" },
    0x14, // EQ
    { push2: "balanceOf" },
    0x57, // JUMPI
    // if (selector == transfer) goto transfer
    { push4: "a9059cbb" },
    0x14, // EQ
    { push2: "transfer" },
    0x57, // JUMPI
    // revert(0, 0)
    0x60,
    0x00,
    0x60,
    0x00,
    0xfd,

    // balanceOf(address owner)
    { label: "balanceOf" },
    0x5b, // JUMPDEST
    0x60,
    0x04,
    0x35, // to = calldataload(4)
    0x54, // SLOAD
    0x60,
    0x00,
    0x52, // MSTORE(0, bal)
    0x60,
    0x20,
    0x60,
    0x00,
    0xf3, // RETURN(0, 32)

    // transfer(address to, uint256 amount)
    { label: "transfer" },
    0x5b, // JUMPDEST
    0x60,
    0x04,
    0x35, // stack: [to]
    0x60,
    0x24,
    0x35, // stack: [amount, to]
    // fromBal = sload(caller)
    0x33, // CALLER
    0x54, // SLOAD -> stack: [fromBal, amount, to]
    // if (fromBal < amount) revert
    0x81, // DUP2 (amount) -> [amount, fromBal, amount, to]
    0x81, // DUP2 (fromBal) -> [fromBal, amount, fromBal, amount, to]
    0x10, // LT (fromBal < amount) -> [lt, fromBal, amount, to]
    { push2: "revert" },
    0x57, // JUMPI -> [fromBal, amount, to]
    // newFromBal = fromBal - amount
    0x81, // DUP2 (amount) -> [amount, fromBal, amount, to]
    0x90, // SWAP1 -> [fromBal, amount, amount, to]
    0x03, // SUB -> [newFromBal, amount, to]
    0x33, // CALLER
    0x55, // SSTORE(caller, newFromBal) -> [amount, to]
    // newToBal = sload(to) + amount
    0x81, // DUP2 (to) -> [to, amount, to]
    0x54, // SLOAD -> [toBal, amount, to]
    0x81, // DUP2 (amount) -> [amount, toBal, amount, to]
    0x01, // ADD -> [newToBal, amount, to]
    0x82, // DUP3 (to) -> [to, newToBal, amount, to]
    0x55, // SSTORE(to, newToBal) -> [amount, to]
    // LOG3(0, 32, TransferTopic, caller, to) with memory[0..32] = amount
    0x80, // DUP1 (amount)
    0x60,
    0x00,
    0x52, // MSTORE(0, amount) -> [amount, to]
    0x81, // DUP2 (to) -> topic2
    0x33, // CALLER -> topic1
    { push32: ERC20_TRANSFER_TOPIC }, // topic0
    0x60,
    0x20, // size = 32
    0x60,
    0x00, // offset = 0
    0xa3, // LOG3 -> [amount, to]
    // return true (1)
    0x60,
    0x01,
    0x60,
    0x00,
    0x52,
    0x60,
    0x20,
    0x60,
    0x00,
    0xf3,

    { label: "revert" },
    0x5b, // JUMPDEST
    0x60,
    0x00,
    0x60,
    0x00,
    0xfd, // REVERT
  ]

  // Pass 1: compute label byte offsets
  const offsets = new Map<string, number>()
  let cursor = 0
  for (const item of items) {
    if (typeof item === "number") {
      cursor += 1
    } else if ("label" in item) {
      offsets.set(item.label, cursor)
    } else if ("push2" in item) {
      cursor += 3
    } else if ("push4" in item) {
      cursor += 5
    } else if ("push32" in item) {
      cursor += 33
    }
  }

  // Pass 2: emit bytes
  const bytes: number[] = []
  for (const item of items) {
    if (typeof item === "number") {
      bytes.push(item)
    } else if ("push2" in item) {
      const target = offsets.get(item.push2)
      if (target === undefined) throw new Error(`Unknown label ${item.push2}`)
      bytes.push(0x61, (target >> 8) & 0xff, target & 0xff)
    } else if ("push4" in item) {
      bytes.push(0x63, ...Buffer.from(item.push4, "hex"))
    } else if ("push32" in item) {
      bytes.push(0x7f, ...Buffer.from(item.push32, "hex"))
    }
  }

  return `0x${Buffer.from(bytes).toString("hex")}`
}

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

async function rpcCall<T>(rpcUrl: string, method: string, params: unknown[] = []): Promise<T> {
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  })
  const body = (await res.json()) as { result?: T; error?: { message: string } }
  if (body.error) {
    throw new Error(`Anvil RPC error (${method}): ${body.error.message}`)
  }
  return body.result as T
}

async function waitForAnvil(rpcUrl: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      await rpcCall<string>(rpcUrl, "eth_blockNumber")
      return
    } catch {
      await new Promise((r) => setTimeout(r, 100))
    }
  }
  throw new Error(`Anvil did not become ready at ${rpcUrl}`)
}

function basicAuthHeader(id: string, secret: string): string {
  return `Basic ${Buffer.from(`${id}:${secret}`, "utf8").toString("base64")}`
}

describe("Live EVM (Anvil) ERC-20 Deposit -> Energy Funding -> Forwarding Sweep -> Exact Reconciliation E2E", () => {
  let anvil: ChildProcess
  let anvilUrl: string
  let evmAdapter: EvmAdapter
  let testApp: E2eTestApp
  let dataSource: TestDataSource

  let projectsService: ProjectsService
  let blockIndexer: BlockIndexerService
  let depositsService: DepositsService
  let forwardingService: ForwardingService
  let energyFundingService: EnergyFundingService
  let withdrawalsService: WithdrawalsService
  let ledgerService: LedgerService

  let userId: bigint
  let projectId: string
  let projectSecret: string

  beforeAll(async () => {
    const port = await getFreePort()
    anvilUrl = `http://127.0.0.1:${port}`
    anvil = spawn("anvil", ["--host", "127.0.0.1", "--port", String(port), "--chain-id", "31337", "--silent"], {
      stdio: "ignore",
    })
    await waitForAnvil(anvilUrl)

    const workerId = `evm_erc20_${process.env.VITEST_WORKER_ID ?? "1"}`
    testApp = await createE2eTestApp(workerId)
    dataSource = await createTestDataSource({ workerId })

    evmAdapter = new EvmAdapter({
      blockchain: Blockchain.Ethereum,
      rpcUrl: anvilUrl,
      requiredConfirmations: 1,
    })
    testApp.app.get(ChainAdapterRegistry).register(evmAdapter)

    projectsService = testApp.app.get(ProjectsService)
    blockIndexer = testApp.app.get(BlockIndexerService)
    depositsService = testApp.app.get(DepositsService)
    forwardingService = testApp.app.get(ForwardingService)
    energyFundingService = testApp.app.get(EnergyFundingService)
    withdrawalsService = testApp.app.get(WithdrawalsService)
    ledgerService = testApp.app.get(LedgerService)
  }, 30_000)

  beforeEach(async () => {
    await truncateAll(dataSource)

    // Install minimal ERC-20 runtime bytecode at the canonical Ethereum USDT contract address
    const bytecode = buildMinimalErc20RuntimeBytecode()
    await rpcCall(anvilUrl, "anvil_setCode", [USDT_CONTRACT, bytecode])
    // Seed ANVIL_ACCOUNT_0 with 1,000 USDT (6 decimals = 1_000_000_000)
    await rpcCall(anvilUrl, "anvil_setStorageAt", [
      USDT_CONTRACT,
      pad32Address(ANVIL_ACCOUNT_0),
      pad32Uint(1_000_000_000n),
    ])

    const [user] = await testApp.database
      .insert(users)
      .values({ email: "erc20-merchant@0xpay.test", passwordHash: "hash", role: Role.Normal })
      .returning()
    userId = user.id

    const project = await projectsService.create({
      userId,
      name: "ERC-20 Treasury Store",
      invoice: { tolerancePercent: 1, minPriceInUsd: 5 },
      webhook: {
        [WebhookType.Invoice]: {
          url: "http://127.0.0.1:9/webhook",
          events: [InvoiceEvent.Paid],
        },
      },
    })
    projectId = project.id
    projectSecret = project.secret
  })

  afterAll(async () => {
    evmAdapter?.destroy()
    await closeE2eTestApp(testApp)
    await dataSource?.destroy()
    anvil?.kill("SIGTERM")
  })

  it("executes real ERC-20 USDT deposit -> ETH energy top-up -> automatic ERC-20 sweep -> exact multi-asset reconciliation", async () => {
    // 1. Create a Gas/Main wallet (via Charge API) and fund it with 1 ETH on Anvil
    const gasChargeRes = await fetch(`${testApp.url}/api/charge/create`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: basicAuthHeader(projectId, projectSecret),
      },
      body: JSON.stringify({
        reference: "gas-tank",
        blockchains: [Blockchain.Ethereum],
      }),
    })
    expect(gasChargeRes.status).toBe(200)
    const gasCharge = (await gasChargeRes.json()) as ChargeResponse
    const mainGasAddress = gasCharge.addresses[Blockchain.Ethereum]!
    const [mainWalletRow] = await testApp.database
      .select()
      .from(chargeWallets)
      .where(eq(chargeWallets.address, mainGasAddress))
    expect(mainWalletRow).toBeDefined()

    // 2. Create a 100 USD invoice in Ethereum USDT (deposit wallet starts with 0 ETH and 0 USDT!)
    const invRes = await fetch(`${testApp.url}/api/invoice/create`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: basicAuthHeader(projectId, projectSecret),
      },
      body: JSON.stringify({
        blockchain: Blockchain.Ethereum,
        token: Token.USDT,
        price: { amount: "100", currency: FiatCurrency.USD },
        reference: "usdt-order-1",
      }),
    })
    expect(invRes.status).toBe(200)
    const invoice = (await invRes.json()) as InvoiceResponse
    const depositAddress = invoice.address
    const depositWalletId = BigInt(invoice.walletId)

    expect(await evmAdapter.getBalance(depositAddress, Token.ETH)).toBe(0n)
    expect(await evmAdapter.getBalance(depositAddress, Token.USDT)).toBe(0n)

    // 3. Send 1 ETH to mainGasWallet AND 100 USDT (ERC-20) to invoice depositAddress on Anvil
    const oneEthWei = 1_000_000_000_000_000_000n
    const hundredUsdtMinor = 100_000_000n // 100 USDT (6 decimals)
    const startHeight = await evmAdapter.getHeight()

    await rpcCall<string>(anvilUrl, "eth_sendTransaction", [
      { from: ANVIL_ACCOUNT_0, to: mainGasAddress, value: `0x${oneEthWei.toString(16)}` },
    ])
    const erc20TransferData = encodeErc20Transfer(depositAddress, hundredUsdtMinor)
    const usdtTxHash = await rpcCall<string>(anvilUrl, "eth_sendTransaction", [
      { from: ANVIL_ACCOUNT_0, to: USDT_CONTRACT, data: erc20TransferData },
    ])
    expect(usdtTxHash).toMatch(/^0x[0-9a-f]{64}$/)

    // 4. Index blocks & confirm both deposits (ETH on mainWallet, ERC-20 USDT on depositWallet)
    await blockIndexer.scanChainOnce(Blockchain.Ethereum, { startFromHeight: startHeight + 1 })

    const allDeposits = await testApp.database.select().from(deposits)
    expect(allDeposits).toHaveLength(2)
    for (const dep of allDeposits) {
      const status = await depositsService.checkAndAdvanceDeposit(dep.id)
      expect(status).toBe(DepositStatus.Confirmed)
    }

    // Verify invoice transitioned to Paid via ERC-20 deposit
    const invAfterDepositRes = await fetch(`${testApp.url}/api/invoice/retrieve?id=${invoice.id}`)
    const invAfterDeposit = (await invAfterDepositRes.json()) as InvoiceResponse
    expect(invAfterDeposit.status).toBe(ChargeInvoiceStatus.Paid)
    expect(invAfterDeposit.totals.confirmed).toBe("100.000000")

    // Verify depositWallet has 100 USDT and strictly 0 ETH
    expect(await evmAdapter.getBalance(depositAddress, Token.USDT)).toBe(hundredUsdtMinor)
    expect(await evmAdapter.getBalance(depositAddress, Token.ETH)).toBe(0n)
    expect(
      await ledgerService.getWalletBalanceMinor(testApp.database, {
        walletId: depositWalletId,
        blockchain: Blockchain.Ethereum,
        token: Token.USDT,
      }),
    ).toBe(hundredUsdtMinor)

    // 5. Evaluate dual-threshold forwarding eligibility
    const forwardingEval = forwardingService.evaluate({
      wallets: [{ walletId: depositWalletId, balanceMinor: hundredUsdtMinor }],
      blockchain: Blockchain.Ethereum,
      token: Token.USDT,
      minWalletBalanceInUsd: "20",
      minTotalBalanceInUsd: "50",
    })
    expect(forwardingEval.triggered).toBe(true)
    expect(forwardingEval.eligibleWalletIds).toEqual([depositWalletId])

    // 6. Estimate required ETH gas for ERC-20 sweep & plan Energy Funding (with auto-sweep enabled!)
    const sweepFeeEstimate = await evmAdapter.estimateFee({
      from: depositAddress,
      to: COLD_VAULT,
      token: Token.USDT,
      amountMinor: hundredUsdtMinor,
    })
    // Add 50% headroom so deposit wallet cleanly covers EIP-1559 maxFeePerGas during broadcast
    const requiredGasMinor = (sweepFeeEstimate.feeMinor * 15_000n) / 10_000n

    const plan = await energyFundingService.planDeltaTopUp({
      userId,
      mainWalletId: mainWalletRow.id,
      blockchain: Blockchain.Ethereum,
      token: Token.USDT,
      targetWalletIds: forwardingEval.eligibleWalletIds,
      requiredNativeGasMinor: requiredGasMinor,
      recipient: COLD_VAULT,
      minWalletBalanceInUsd: "20",
      startWithdrawalProcess: true,
    })
    expect(plan.fundingId).not.toBeNull()
    expect(plan.transferIds).toHaveLength(1)
    expect(plan.planned).toEqual([{ walletId: depositWalletId, topUpMinor: requiredGasMinor }])

    // 7. Execute Energy Funding step 1 (sign & broadcast ETH top-up from mainWallet -> depositWallet)
    const fundStep1 = await energyFundingService.executeFundingStep(plan.transferIds[0])
    expect(fundStep1.status).toBe(TransferExecutionStatus.Broadcasted)

    // Execute Energy Funding step 2 (confirm ETH top-up -> record energy_fund in ledger -> auto-create ERC-20 sweep!)
    const fundStep2 = await energyFundingService.executeFundingStep(plan.transferIds[0])
    expect(fundStep2.status).toBe(TransferExecutionStatus.Completed)
    expect(fundStep2.withdrawalId).toBeDefined()
    expect(fundStep2.sweepTransferIds).toHaveLength(1)

    // Verify energy funding marked Finished
    const [fundingRow] = await testApp.database
      .select()
      .from(energyFundings)
      .where(eq(energyFundings.id, plan.fundingId!))
    expect(fundingRow.stage).toBe(TransferStage.Finished)

    // Verify depositWallet received exact ETH top-up on-chain, while Ledger already reserved sweep gas in clearing:sweep
    const sweepTransferId = fundStep2.sweepTransferIds![0]
    const [plannedSweepRow] = await testApp.database
      .select()
      .from(withdrawalTransfers)
      .where(eq(withdrawalTransfers.id, sweepTransferId))
    const reservedSweepGas = BigInt(plannedSweepRow.estimatedFeeMinor)
    expect(reservedSweepGas).toBeGreaterThan(0n)

    expect(await evmAdapter.getBalance(depositAddress, Token.ETH)).toBe(requiredGasMinor)
    expect(
      await ledgerService.getWalletBalanceMinor(testApp.database, {
        walletId: depositWalletId,
        blockchain: Blockchain.Ethereum,
        token: Token.ETH,
      }),
    ).toBe(requiredGasMinor - reservedSweepGas)

    // 8. Execute the automatically triggered ERC-20 sweep (depositWallet -> COLD_VAULT)
    const sweepStep1 = await withdrawalsService.executeSweepStep(sweepTransferId)
    expect(sweepStep1).toBe(TransferExecutionStatus.Broadcasted)

    const sweepStep2 = await withdrawalsService.executeSweepStep(sweepTransferId)
    expect(sweepStep2).toBe(TransferExecutionStatus.Completed)

    const [sweepRow] = await testApp.database
      .select()
      .from(withdrawalTransfers)
      .where(eq(withdrawalTransfers.id, sweepTransferId))
    expect(sweepRow.status).toBe(TransferExecutionStatus.Completed)
    expect(sweepRow.tx?.txid).toMatch(/^0x[0-9a-f]{64}$/)

    // 9. EXACT MULTI-ASSET RECONCILIATION (USDT + ETH across depositWallet, mainWallet, and COLD_VAULT)
    expect(await evmAdapter.getBalance(COLD_VAULT, Token.USDT)).toBe(hundredUsdtMinor)
    expect(await evmAdapter.getBalance(depositAddress, Token.USDT)).toBe(0n)
    expect(
      await ledgerService.getWalletBalanceMinor(testApp.database, {
        walletId: depositWalletId,
        blockchain: Blockchain.Ethereum,
        token: Token.USDT,
      }),
    ).toBe(0n)

    const depositEthOnChain = await evmAdapter.getBalance(depositAddress, Token.ETH)
    const depositEthLedger = await ledgerService.getWalletBalanceMinor(testApp.database, {
      walletId: depositWalletId,
      blockchain: Blockchain.Ethereum,
      token: Token.ETH,
    })
    expect(depositEthLedger).toBe(depositEthOnChain)
    expect(depositEthOnChain).toBeGreaterThan(0n) // unused gas headroom preserved

    const mainEthOnChain = await evmAdapter.getBalance(mainGasAddress, Token.ETH)
    const mainEthLedger = await ledgerService.getWalletBalanceMinor(testApp.database, {
      walletId: mainWalletRow.id,
      blockchain: Blockchain.Ethereum,
      token: Token.ETH,
    })
    expect(mainEthLedger).toBe(mainEthOnChain)
    expect(mainEthOnChain).toBeLessThan(oneEthWei)

    // Verify delta top-up idempotency: requesting <= leftover ETH skips wallet; requesting more plans ONLY the delta
    // and immediately reserves (delta + estimatedFee) from mainWallet into clearing:energy!
    const skipPlan = await energyFundingService.planDeltaTopUp({
      userId,
      mainWalletId: mainWalletRow.id,
      blockchain: Blockchain.Ethereum,
      token: Token.USDT,
      targetWalletIds: [depositWalletId],
      requiredNativeGasMinor: depositEthLedger,
      recipient: COLD_VAULT,
      minWalletBalanceInUsd: "20",
      startWithdrawalProcess: false,
    })
    expect(skipPlan.fundingId).toBeNull()
    expect(skipPlan.skippedWalletIds).toEqual([depositWalletId])

    const deltaPlan = await energyFundingService.planDeltaTopUp({
      userId,
      mainWalletId: mainWalletRow.id,
      blockchain: Blockchain.Ethereum,
      token: Token.USDT,
      targetWalletIds: [depositWalletId],
      requiredNativeGasMinor: depositEthLedger + 50_000n,
      recipient: COLD_VAULT,
      minWalletBalanceInUsd: "20",
      startWithdrawalProcess: false,
    })
    expect(deltaPlan.planned).toEqual([{ walletId: depositWalletId, topUpMinor: 50_000n }])
    const mainEthAfterReserve = await ledgerService.getWalletBalanceMinor(testApp.database, {
      walletId: mainWalletRow.id,
      blockchain: Blockchain.Ethereum,
      token: Token.ETH,
    })
    expect(mainEthAfterReserve).toBeLessThan(mainEthLedger)

    // Verify full double-entry ledger mathematical integrity (zero unbalanced, zero mismatch, zero negative)
    const integrity = await ledgerService.auditIntegrity()
    expect(integrity.ok).toBe(true)
    expect(integrity.unbalancedTransactions).toHaveLength(0)
    expect(integrity.balanceMismatches).toHaveLength(0)
    expect(integrity.negativeViolations).toHaveLength(0)

    // Ensure charge rows reflect both Charge (gas tank) and Invoice (USDT deposit)
    const allCharges = await testApp.database.select().from(charges)
    expect(allCharges.map((c) => c.type).sort()).toEqual([ChargeType.Charge, ChargeType.Invoice].sort())
  }, 30_000)
})
