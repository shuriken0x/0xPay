import { ChainAdapterRegistry, EvmAdapter, SolanaAdapter, UtxoAdapter } from "@chains"
import { Blockchain, FiatCurrency, Token, TokenService } from "@share"
import { charges, chargeWallets, deposits, energyFundingTransfers, users, withdrawalTransfers } from "@share/db/schema"
import { DepositStatus, Role, TransferExecutionStatus } from "@share/entities"
import type { ChargeResponse, InvoiceResponse } from "@share/schemas"
import { eq, inArray } from "drizzle-orm"
import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import net from "node:net"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { BlockIndexerService, DepositsService } from "../src/modules/deposits"
import { LedgerService } from "../src/modules/ledger"
import { ProjectsService } from "../src/modules/projects"
import { EnergyFundingService, TreasurySchedulerService, WithdrawalsService } from "../src/modules/treasury"
import { createTestDataSource, truncateAll, type TestDataSource } from "./helpers/data-source"
import { closeE2eTestApp, createE2eTestApp, type E2eTestApp } from "./helpers/e2e-app"

const ANVIL_ACCOUNT_0 = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266"
const EVM_COLD_VAULT = "0x000000000000000000000000000000000000c01d"
const BTC_RPC_USER = "0xpay"
const BTC_RPC_PASS = "0xpayregtest"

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

function basicAuthHeader(id: string, secret: string): string {
  return `Basic ${Buffer.from(`${id}:${secret}`, "utf8").toString("base64")}`
}

async function evmRpc<T>(rpcUrl: string, method: string, params: unknown[] = []): Promise<T> {
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  })
  const body = (await res.json()) as { result?: T; error?: { message: string } }
  if (body.error) throw new Error(`Anvil RPC error (${method}): ${body.error.message}`)
  return body.result as T
}

async function btcRpc<T>(rpcUrl: string, method: string, params: unknown[] = [], walletName?: string): Promise<T> {
  const endpoint = walletName ? `${rpcUrl}/wallet/${encodeURIComponent(walletName)}` : rpcUrl
  const auth = Buffer.from(`${BTC_RPC_USER}:${BTC_RPC_PASS}`, "utf8").toString("base64")
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Basic ${auth}` },
    body: JSON.stringify({ jsonrpc: "1.0", id: "0xpay", method, params }),
  })
  const body = (await res.json()) as { result?: T; error?: { code: number; message: string } | null }
  if (body.error) throw new Error(`bitcoind RPC error (${method}): [${body.error.code}] ${body.error.message}`)
  return body.result as T
}

async function solanaRpc<T>(rpcUrl: string, method: string, params: unknown[] = []): Promise<T> {
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  })
  const body = (await res.json()) as { result?: T; error?: { message: string } }
  if (body.error) throw new Error(`Surfpool RPC error (${method}): ${body.error.message}`)
  return body.result as T
}

async function waitFor<T>(fn: () => Promise<T>, label: string, timeoutMs = 25_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      return await fn()
    } catch {
      await new Promise((r) => setTimeout(r, 150))
    }
  }
  throw new Error(`Timed out waiting for ${label}`)
}

async function waitForSolanaSig(rpcUrl: string, signature: string, timeoutMs = 20_000): Promise<number> {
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

describe("Live Multi-Node Concurrency & Parallel Broadcast E2E (Anvil + Bitcoin Core + Surfpool)", () => {
  let anvil: ChildProcess
  let bitcoind: ChildProcess
  let surfpool: ChildProcess
  let btcContainerName: string

  let anvilUrl: string
  let btcRpcUrl: string
  let surfpoolUrl: string
  let btcMinerAddress: string

  let evmAdapter: EvmAdapter
  let utxoAdapter: UtxoAdapter
  let solanaAdapter: SolanaAdapter

  let testApp: E2eTestApp
  let dataSource: TestDataSource

  let projectsService: ProjectsService
  let blockIndexer: BlockIndexerService
  let depositsService: DepositsService
  let energyFundingService: EnergyFundingService
  let withdrawalsService: WithdrawalsService
  let treasuryScheduler: TreasurySchedulerService
  let ledgerService: LedgerService

  let userId: bigint
  let projectId: string
  let projectSecret: string

  beforeAll(async () => {
    const [anvilPort, btcRpcPort, btcP2pPort, solRpcPort, solWsPort] = await Promise.all([
      getFreePort(),
      getFreePort(),
      getFreePort(),
      getFreePort(),
      getFreePort(),
    ])

    anvilUrl = `http://127.0.0.1:${anvilPort}`
    btcRpcUrl = `http://127.0.0.1:${btcRpcPort}`
    surfpoolUrl = `http://127.0.0.1:${solRpcPort}`
    btcContainerName = `0xpay-btc-conc-${btcRpcPort}`

    // Boot all 3 local test nodes in parallel
    anvil = spawn("anvil", ["--host", "127.0.0.1", "--port", String(anvilPort), "--silent"], { stdio: "ignore" })
    bitcoind = spawn(
      "docker",
      [
        "run",
        "--rm",
        "--name",
        btcContainerName,
        "-p",
        `127.0.0.1:${btcRpcPort}:${btcRpcPort}`,
        "kylemanna/bitcoind:dev",
        "bitcoind",
        "-regtest",
        "-server=1",
        "-txindex=1",
        "-fallbackfee=0.0001",
        `-rpcuser=${BTC_RPC_USER}`,
        `-rpcpassword=${BTC_RPC_PASS}`,
        `-rpcport=${btcRpcPort}`,
        `-port=${btcP2pPort}`,
        "-rpcallowip=0.0.0.0/0",
        `-rpcbind=0.0.0.0:${btcRpcPort}`,
        "-printtoconsole=0",
      ],
      { stdio: "ignore" },
    )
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
        String(solRpcPort),
        "--ws-port",
        String(solWsPort),
        "--slot-time",
        "150",
        "--airdrop-amount",
        "0",
      ],
      { stdio: "ignore" },
    )

    await Promise.all([
      waitFor(() => evmRpc<string>(anvilUrl, "eth_blockNumber"), "Anvil"),
      waitFor(() => btcRpc<number>(btcRpcUrl, "getblockcount"), "bitcoind regtest"),
      waitFor(() => solanaRpc<number>(surfpoolUrl, "getSlot", [{ commitment: "confirmed" }]), "Surfpool"),
    ])

    // Prepare Bitcoin regtest miner wallet (101 blocks for spendable coinbase)
    await btcRpc(btcRpcUrl, "createwallet", ["miner"])
    btcMinerAddress = await btcRpc<string>(btcRpcUrl, "getnewaddress", ["", "bech32"], "miner")
    await btcRpc<string[]>(btcRpcUrl, "generatetoaddress", [101, btcMinerAddress], "miner")

    const workerId = `concurrent_nodes_${process.env.VITEST_WORKER_ID ?? "1"}`
    testApp = await createE2eTestApp(workerId)
    dataSource = await createTestDataSource({ workerId })

    evmAdapter = new EvmAdapter({ blockchain: Blockchain.Ethereum, rpcUrl: anvilUrl, requiredConfirmations: 1 })
    utxoAdapter = new UtxoAdapter({
      blockchain: Blockchain.Bitcoin,
      rpcUrl: `http://${BTC_RPC_USER}:${BTC_RPC_PASS}@127.0.0.1:${btcRpcPort}`,
      networkVariant: "regtest",
      requiredConfirmations: 2,
      feeRateSatPerVb: 10,
    })
    solanaAdapter = new SolanaAdapter({ rpcUrl: surfpoolUrl, requiredConfirmations: 1 })

    const registry = testApp.app.get(ChainAdapterRegistry)
    registry.register(evmAdapter)
    registry.register(utxoAdapter)
    registry.register(solanaAdapter)

    projectsService = testApp.app.get(ProjectsService)
    blockIndexer = testApp.app.get(BlockIndexerService)
    depositsService = testApp.app.get(DepositsService)
    energyFundingService = testApp.app.get(EnergyFundingService)
    withdrawalsService = testApp.app.get(WithdrawalsService)
    treasuryScheduler = testApp.app.get(TreasurySchedulerService)
    ledgerService = testApp.app.get(LedgerService)
  }, 60_000)

  beforeEach(async () => {
    await truncateAll(dataSource)

    const [user] = await testApp.database
      .insert(users)
      .values({ email: "concurrency-merchant@0xpay.test", passwordHash: "hash", role: Role.Normal })
      .returning()
    userId = user.id

    const project = await projectsService.create({
      userId,
      name: "Concurrency Stress Store",
      invoice: { tolerancePercent: 1, minPriceInUsd: 5 },
    })
    projectId = project.id
    projectSecret = project.secret
  })

  afterAll(async () => {
    evmAdapter?.destroy()
    await closeE2eTestApp(testApp)
    await dataSource?.destroy()
    anvil?.kill("SIGTERM")
    surfpool?.kill("SIGTERM")
    try {
      execFileSync("docker", ["rm", "-f", btcContainerName], { stdio: "ignore" })
    } catch {
      bitcoind?.kill("SIGTERM")
    }
  })

  it("Anvil (EVM): serializes concurrent energy funding from the same mainWallet (zero nonce collisions) & prevents duplicate concurrent sweeps", async () => {
    // 1. Create 1 main gas wallet + 3 target wallets
    const createEthCharge = async (reference: string) => {
      const res = await fetch(`${testApp.url}/api/charge/create`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: basicAuthHeader(projectId, projectSecret),
        },
        body: JSON.stringify({ reference, blockchains: [Blockchain.Ethereum] }),
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as ChargeResponse
      const [wallet] = await testApp.database.select().from(chargeWallets).where(eq(chargeWallets.chargeId, body.id))
      return { chargeId: body.id, walletId: wallet.id, address: wallet.address! }
    }

    const [mainW, target1, target2, target3] = await Promise.all([
      createEthCharge("main-gas-wallet"),
      createEthCharge("target-wallet-1"),
      createEthCharge("target-wallet-2"),
      createEthCharge("target-wallet-3"),
    ])

    await testApp.database.update(charges).set({ special: true }).where(eq(charges.id, mainW.chargeId))

    // Fund main wallet with 5 ETH on Anvil and index into Ledger
    const heightBefore = await evmAdapter.getHeight()
    const fundEth = TokenService.toMinorUnits("5", { token: Token.ETH, blockchain: Blockchain.Ethereum })
    await evmRpc(anvilUrl, "eth_sendTransaction", [
      { from: ANVIL_ACCOUNT_0, to: mainW.address, value: `0x${fundEth.toString(16)}` },
    ])
    await evmRpc(anvilUrl, "evm_mine", [])
    await blockIndexer.scanChainOnce(Blockchain.Ethereum, { startFromHeight: heightBefore + 1 })

    const [mainDeposit] = await testApp.database.select().from(deposits).where(eq(deposits.walletId, mainW.walletId))
    expect(await depositsService.checkAndAdvanceDeposit(mainDeposit.id)).toBe(DepositStatus.Confirmed)

    // 2. Plan EnergyFunding for ALL 3 target wallets (0.2 ETH each) from the SAME mainWallet
    const topUpMinor = TokenService.toMinorUnits("0.2", { token: Token.ETH, blockchain: Blockchain.Ethereum })
    const plan = await energyFundingService.planDeltaTopUp({
      userId,
      mainWalletId: mainW.walletId,
      blockchain: Blockchain.Ethereum,
      token: Token.ETH,
      targetWalletIds: [target1.walletId, target2.walletId, target3.walletId],
      requiredNativeGasMinor: topUpMinor,
      recipient: EVM_COLD_VAULT,
      minWalletBalanceInUsd: "1",
      startWithdrawalProcess: false,
    })
    expect(plan.transferIds).toHaveLength(3)

    // 3. Fire 6 concurrent executeFundingStep calls (3 distinct transfers × 2 duplicate races simultaneously!)
    const wave1 = await Promise.all([
      energyFundingService.executeFundingStep(plan.transferIds[0]),
      energyFundingService.executeFundingStep(plan.transferIds[0]),
      energyFundingService.executeFundingStep(plan.transferIds[1]),
      energyFundingService.executeFundingStep(plan.transferIds[1]),
      energyFundingService.executeFundingStep(plan.transferIds[2]),
      energyFundingService.executeFundingStep(plan.transferIds[2]),
    ])

    // Zero failures: every transfer either broadcasted cleanly or deferred safely behind the mainWallet gate
    expect(wave1.every((r) => r.status !== TransferExecutionStatus.Failed)).toBe(true)

    // Advance any deferred (Planned) transfers until all 3 are Broadcasted (simulating pg-boss retry after 1.5s)
    for (let round = 0; round < 5; round++) {
      const rows = await testApp.database
        .select()
        .from(energyFundingTransfers)
        .where(inArray(energyFundingTransfers.id, plan.transferIds))
      const pending = rows.filter((r) => r.status !== TransferExecutionStatus.Broadcasted)
      if (pending.length === 0) break
      await Promise.all(pending.map((r) => energyFundingService.executeFundingStep(r.id, round + 1)))
    }

    await evmRpc(anvilUrl, "evm_mine", [])

    // Confirm all 3 energy funding transfers in parallel
    const confirmedFunding = await Promise.all(
      plan.transferIds.map((id) => energyFundingService.executeFundingStep(id)),
    )
    expect(confirmedFunding.every((r) => r.status === TransferExecutionStatus.Completed)).toBe(true)

    const fundingRows = await testApp.database
      .select()
      .from(energyFundingTransfers)
      .where(inArray(energyFundingTransfers.id, plan.transferIds))
    const uniqueFundingTxids = new Set(fundingRows.map((r) => r.tx?.txid))
    expect(uniqueFundingTxids.size).toBe(3)

    // Verify idempotent re-broadcast directly on live Anvil (re-sending already-mined rawTx returns same txid)
    const sampleRaw = fundingRows[0].tx!.raw
    const sampleTxid = fundingRows[0].tx!.txid
    const rebroadcasts = await Promise.all([evmAdapter.broadcast(sampleRaw), evmAdapter.broadcast(sampleRaw)])
    expect(rebroadcasts[0].txid).toBe(sampleTxid)
    expect(rebroadcasts[1].txid).toBe(sampleTxid)

    // 4. Sweep all 3 target wallets in parallel with duplicate concurrent executeSweepStep calls (6 concurrent calls)
    const sweep = await withdrawalsService.createSweep({
      userId,
      blockchain: Blockchain.Ethereum,
      token: Token.ETH,
      recipient: EVM_COLD_VAULT,
      walletIds: [target1.walletId, target2.walletId, target3.walletId],
    })
    expect(sweep.transferIds).toHaveLength(3)

    const sweepBroadcastWave = await Promise.all(
      sweep.transferIds.flatMap((id) => [
        withdrawalsService.executeSweepStep(id),
        withdrawalsService.executeSweepStep(id),
      ]),
    )
    expect(sweepBroadcastWave.every((s) => s !== TransferExecutionStatus.Failed)).toBe(true)

    await evmRpc(anvilUrl, "evm_mine", [])

    const sweepConfirmWave = await Promise.all(sweep.transferIds.map((id) => withdrawalsService.executeSweepStep(id)))
    expect(sweepConfirmWave.every((s) => s === TransferExecutionStatus.Completed)).toBe(true)

    const sweepRows = await testApp.database
      .select()
      .from(withdrawalTransfers)
      .where(inArray(withdrawalTransfers.id, sweep.transferIds))
    const totalSweptWei = sweepRows.reduce((acc, r) => acc + BigInt(r.amountMinor), 0n)
    expect(await evmAdapter.getBalance(EVM_COLD_VAULT, Token.ETH)).toBe(totalSweptWei)

    const integrity = await ledgerService.auditIntegrity()
    expect(integrity.ok).toBe(true)

    // Verify TreasurySchedulerService watchdog & forwarding cycle execute cleanly
    const watchdogRes = await treasuryScheduler.runWatchdog(0)
    expect(watchdogRes).toEqual({ reEnqueuedSweeps: 0, reEnqueuedEnergyFundings: 0 })
    const forwardingRes = await treasuryScheduler.runAllForwardingCycles()
    expect(forwardingRes.errors).toBe(0)
  }, 45_000)

  it("Bitcoin Core (regtest): handles concurrent duplicate sweep claims, idempotent re-broadcast (-27), and 2nd sweep via spentUtxos filtering", async () => {
    // 1. Create a BTC invoice wallet
    const invRes = await fetch(`${testApp.url}/api/invoice/create`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: basicAuthHeader(projectId, projectSecret),
      },
      body: JSON.stringify({
        blockchain: Blockchain.Bitcoin,
        token: Token.BTC,
        price: { amount: "900", currency: FiatCurrency.USD },
        reference: "btc-conc-1",
      }),
    })
    expect(invRes.status).toBe(200)
    const invoice = (await invRes.json()) as InvoiceResponse
    const walletId = BigInt(invoice.walletId)
    const depositAddress = invoice.address
    const coldVault = await btcRpc<string>(btcRpcUrl, "getnewaddress", ["vault-conc", "bech32"], "miner")

    // 2. Deposit #1 (0.04 BTC) -> confirm
    const h1 = await utxoAdapter.getHeight()
    const txid1 = await btcRpc<string>(btcRpcUrl, "sendtoaddress", [depositAddress, 0.04], "miner")
    await btcRpc<string[]>(btcRpcUrl, "generatetoaddress", [2, btcMinerAddress], "miner")
    await blockIndexer.scanChainOnce(Blockchain.Bitcoin, { startFromHeight: h1 + 1 })

    const [dep1] = await testApp.database.select().from(deposits).where(eq(deposits.txid, txid1))
    expect(await depositsService.checkAndAdvanceDeposit(dep1.id)).toBe(DepositStatus.Confirmed)

    // 3. Sweep #1 with 3 concurrent duplicate executeSweepStep calls
    const sweep1 = await withdrawalsService.createSweep({
      userId,
      blockchain: Blockchain.Bitcoin,
      token: Token.BTC,
      recipient: coldVault,
      walletIds: [walletId],
    })
    expect(sweep1.transferIds).toHaveLength(1)

    const race1 = await Promise.all([
      withdrawalsService.executeSweepStep(sweep1.transferIds[0]),
      withdrawalsService.executeSweepStep(sweep1.transferIds[0]),
      withdrawalsService.executeSweepStep(sweep1.transferIds[0]),
    ])
    expect(race1).toContain(TransferExecutionStatus.Broadcasted)
    expect(race1.every((s) => s !== TransferExecutionStatus.Failed)).toBe(true)

    await btcRpc<string[]>(btcRpcUrl, "generatetoaddress", [2, btcMinerAddress], "miner")
    expect(await withdrawalsService.executeSweepStep(sweep1.transferIds[0])).toBe(TransferExecutionStatus.Completed)

    const [sweep1Row] = await testApp.database
      .select()
      .from(withdrawalTransfers)
      .where(eq(withdrawalTransfers.id, sweep1.transferIds[0]))
    expect(sweep1Row.tx?.meta?.spentUtxos).toHaveLength(1)

    // Live idempotent re-broadcast check against bitcoind (-27 already in block chain -> returns same txid!)
    const idempotentBtc = await utxoAdapter.broadcast(sweep1Row.tx!.raw)
    expect(idempotentBtc.txid).toBe(sweep1Row.tx!.txid)

    // 4. Deposit #2 (0.03 BTC) + Deposit #3 (0.02 BTC) to the EXACT SAME wallet (multi-UTXO!)
    //    -> Sweep #2 MUST exclude spent UTXO from Sweep #1 AND estimate fee for 2 UTXO inputs cleanly!
    const h2 = await utxoAdapter.getHeight()
    const txid2 = await btcRpc<string>(btcRpcUrl, "sendtoaddress", [depositAddress, 0.03], "miner")
    const txid3 = await btcRpc<string>(btcRpcUrl, "sendtoaddress", [depositAddress, 0.02], "miner")
    await btcRpc<string[]>(btcRpcUrl, "generatetoaddress", [2, btcMinerAddress], "miner")
    await blockIndexer.scanChainOnce(Blockchain.Bitcoin, { startFromHeight: h2 + 1 })

    const newDeps = await testApp.database
      .select()
      .from(deposits)
      .where(inArray(deposits.txid, [txid2, txid3]))
    expect(newDeps).toHaveLength(2)
    for (const d of newDeps) {
      expect(await depositsService.checkAndAdvanceDeposit(d.id)).toBe(DepositStatus.Confirmed)
    }

    const sweep2 = await withdrawalsService.createSweep({
      userId,
      blockchain: Blockchain.Bitcoin,
      token: Token.BTC,
      recipient: coldVault,
      walletIds: [walletId],
    })
    expect(sweep2.transferIds).toHaveLength(1)

    expect(await withdrawalsService.executeSweepStep(sweep2.transferIds[0])).toBe(TransferExecutionStatus.Broadcasted)
    await btcRpc<string[]>(btcRpcUrl, "generatetoaddress", [2, btcMinerAddress], "miner")
    expect(await withdrawalsService.executeSweepStep(sweep2.transferIds[0])).toBe(TransferExecutionStatus.Completed)

    const [sweep2Row] = await testApp.database
      .select()
      .from(withdrawalTransfers)
      .where(eq(withdrawalTransfers.id, sweep2.transferIds[0]))
    expect(sweep2Row.tx?.meta?.spentUtxos).toHaveLength(2)
    const expectedVaultBalance = BigInt(sweep1Row.amountMinor) + BigInt(sweep2Row.amountMinor)
    expect(await utxoAdapter.getBalance(coldVault)).toBe(expectedVaultBalance)
    expect(await utxoAdapter.getBalance(depositAddress)).toBe(0n)

    const integrity = await ledgerService.auditIntegrity()
    expect(integrity.ok).toBe(true)

    // Verify TreasurySchedulerService watchdog & forwarding cycle execute cleanly
    const watchdogRes = await treasuryScheduler.runWatchdog(0)
    expect(watchdogRes).toEqual({ reEnqueuedSweeps: 0, reEnqueuedEnergyFundings: 0 })
    const forwardingRes = await treasuryScheduler.runAllForwardingCycles()
    expect(forwardingRes.errors).toBe(0)
  }, 45_000)

  it("Solana (Surfpool): executes concurrent multi-wallet sweeps & duplicate step races with exact lamport reconciliation", async () => {
    // 1. Create 2 Solana charge wallets + 1 external recipient wallet
    const createSolCharge = async (reference: string) => {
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
      return { walletId: wallet.id, address: wallet.address! }
    }

    const [solW1, solW2, recipientW] = await Promise.all([
      createSolCharge("sol-src-1"),
      createSolCharge("sol-src-2"),
      createSolCharge("sol-dest"),
    ])

    // Fund 2 separate customer accounts on Surfpool and send 2 SOL to each deposit wallet in parallel
    const depositLamports = TokenService.toMinorUnits("2", { token: Token.SOL, blockchain: Blockchain.Solana })
    const customerFund = TokenService.toMinorUnits("4", { token: Token.SOL, blockchain: Blockchain.Solana })

    const sendDeposit = async (seedHex: string, to: string) => {
      const customer = await solanaAdapter.deriveAddress({ seedHex, derivationIndex: 0 })
      const airdropSig = await solanaRpc<string>(surfpoolUrl, "requestAirdrop", [
        customer.address,
        Number(customerFund),
      ])
      await waitForSolanaSig(surfpoolUrl, airdropSig)
      const built = await solanaAdapter.buildAndSignTransfer({
        from: customer.address,
        to,
        token: Token.SOL,
        amountMinor: depositLamports,
        seedHex,
        derivationIndex: 0,
      })
      const bc = await solanaAdapter.broadcast(built.rawTx)
      const slot = await waitForSolanaSig(surfpoolUrl, bc.txid)
      return { txid: bc.txid, slot }
    }

    const [d1, d2] = await Promise.all([
      sendDeposit("22".repeat(32), solW1.address),
      sendDeposit("33".repeat(32), solW2.address),
    ])

    await blockIndexer.scanChainOnce(Blockchain.Solana, {
      startFromHeight: Math.max(0, Math.min(d1.slot, d2.slot) - 1),
    })

    const depRows = await testApp.database
      .select()
      .from(deposits)
      .where(inArray(deposits.txid, [d1.txid, d2.txid]))
    expect(depRows).toHaveLength(2)

    const confirmedDeps = await Promise.all(depRows.map((d) => depositsService.checkAndAdvanceDeposit(d.id)))
    expect(confirmedDeps).toEqual([DepositStatus.Confirmed, DepositStatus.Confirmed])

    // 2. Sweep both Solana wallets concurrently (2 wallets × 2 duplicate executeSweepStep races simultaneously!)
    const sweep = await withdrawalsService.createSweep({
      userId,
      blockchain: Blockchain.Solana,
      token: Token.SOL,
      recipient: recipientW.address,
      walletIds: [solW1.walletId, solW2.walletId],
    })
    expect(sweep.transferIds).toHaveLength(2)

    const sweepWave = await Promise.all([
      withdrawalsService.executeSweepStep(sweep.transferIds[0]),
      withdrawalsService.executeSweepStep(sweep.transferIds[0]),
      withdrawalsService.executeSweepStep(sweep.transferIds[1]),
      withdrawalsService.executeSweepStep(sweep.transferIds[1]),
    ])
    expect(sweepWave.every((s) => s !== TransferExecutionStatus.Failed)).toBe(true)

    const sweepRows = await testApp.database
      .select()
      .from(withdrawalTransfers)
      .where(inArray(withdrawalTransfers.id, sweep.transferIds))
    expect(sweepRows.every((r) => r.status === TransferExecutionStatus.Broadcasted && Boolean(r.tx?.txid))).toBe(true)

    await Promise.all(sweepRows.map((r) => waitForSolanaSig(surfpoolUrl, r.tx!.txid)))

    // Live idempotent re-broadcast check against Surfpool (AlreadyProcessed -> returns same txid)
    const rebroadcastSol = await solanaAdapter.broadcast(sweepRows[0].tx!.raw)
    expect(rebroadcastSol.txid).toBe(sweepRows[0].tx!.txid)

    // Confirm both sweeps in parallel
    const confirmWave = await Promise.all(sweep.transferIds.map((id) => withdrawalsService.executeSweepStep(id)))
    expect(confirmWave).toEqual([TransferExecutionStatus.Completed, TransferExecutionStatus.Completed])

    // Exact lamport reconciliation across recipient & both source wallets
    const totalSweptLamports = sweepRows.reduce((acc, r) => acc + BigInt(r.amountMinor), 0n)
    expect(await solanaAdapter.getBalance(recipientW.address, Token.SOL)).toBe(totalSweptLamports)

    for (const w of [solW1, solW2]) {
      const onChain = await solanaAdapter.getBalance(w.address, Token.SOL)
      const ledgerBal = await ledgerService.getWalletBalanceMinor(testApp.database, {
        walletId: w.walletId,
        blockchain: Blockchain.Solana,
        token: Token.SOL,
      })
      expect(ledgerBal).toBe(onChain)
      expect(onChain).toBe(0n)
    }

    const integrity = await ledgerService.auditIntegrity()
    expect(integrity.ok).toBe(true)

    // Verify TreasurySchedulerService watchdog & forwarding cycle execute cleanly
    const watchdogRes = await treasuryScheduler.runWatchdog(0)
    expect(watchdogRes).toEqual({ reEnqueuedSweeps: 0, reEnqueuedEnergyFundings: 0 })
    const forwardingRes = await treasuryScheduler.runAllForwardingCycles()
    expect(forwardingRes.errors).toBe(0)
  }, 45_000)
})
