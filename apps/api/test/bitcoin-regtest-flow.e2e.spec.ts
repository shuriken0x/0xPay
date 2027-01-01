import { ChainAdapterRegistry, UtxoAdapter } from "@chains"
import { Blockchain, FiatCurrency, Token } from "@share"
import { chargeWallets, deposits, users, withdrawalTransfers } from "@share/db/schema"
import { ChargeInvoiceStatus, DepositStatus, Role, TransferExecutionStatus } from "@share/entities"
import type { ChargeResponse, InvoiceResponse } from "@share/schemas"
import { eq, inArray } from "drizzle-orm"
import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import net from "node:net"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { BlockIndexerService, DepositsService } from "../src/modules/deposits"
import { LedgerService } from "../src/modules/ledger"
import { ProjectsService } from "../src/modules/projects"
import { WithdrawalsService } from "../src/modules/treasury"
import { createTestDataSource, truncateAll, type TestDataSource } from "./helpers/data-source"
import { closeE2eTestApp, createE2eTestApp, type E2eTestApp } from "./helpers/e2e-app"

const RPC_USER = "0xpay"
const RPC_PASS = "0xpayregtest"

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

async function btcRpc<T>(rpcUrl: string, method: string, params: unknown[] = [], walletName?: string): Promise<T> {
  const endpoint = walletName ? `${rpcUrl}/wallet/${encodeURIComponent(walletName)}` : rpcUrl
  const auth = Buffer.from(`${RPC_USER}:${RPC_PASS}`, "utf8").toString("base64")
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Basic ${auth}`,
    },
    body: JSON.stringify({ jsonrpc: "1.0", id: "0xpay", method, params }),
  })
  const body = (await res.json()) as { result?: T; error?: { code: number; message: string } | null }
  if (body.error) {
    throw new Error(`bitcoind RPC error (${method}): [${body.error.code}] ${body.error.message}`)
  }
  return body.result as T
}

async function waitForBitcoind(rpcUrl: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      await btcRpc<number>(rpcUrl, "getblockcount")
      return
    } catch {
      await new Promise((r) => setTimeout(r, 200))
    }
  }
  throw new Error(`bitcoind regtest did not become ready at ${rpcUrl}`)
}

function basicAuthHeader(id: string, secret: string): string {
  return `Basic ${Buffer.from(`${id}:${secret}`, "utf8").toString("base64")}`
}

describe("Live Bitcoin Core (regtest) Deposit -> Confirmations -> Signed SegWit Sweep E2E", () => {
  let containerName: string
  let bitcoind: ChildProcess
  let rpcBaseUrl: string
  let utxoAdapter: UtxoAdapter
  let testApp: E2eTestApp
  let dataSource: TestDataSource

  let projectsService: ProjectsService
  let blockIndexer: BlockIndexerService
  let depositsService: DepositsService
  let withdrawalsService: WithdrawalsService
  let ledgerService: LedgerService

  let minerAddress: string
  let userId: bigint
  let projectId: string
  let projectSecret: string

  beforeAll(async () => {
    const rpcPort = await getFreePort()
    const p2pPort = await getFreePort()
    containerName = `0xpay-btc-regtest-${rpcPort}`
    rpcBaseUrl = `http://127.0.0.1:${rpcPort}`

    bitcoind = spawn(
      "docker",
      [
        "run",
        "--rm",
        "--name",
        containerName,
        "-p",
        `127.0.0.1:${rpcPort}:${rpcPort}`,
        "kylemanna/bitcoind:dev",
        "bitcoind",
        "-regtest",
        "-server=1",
        "-txindex=1",
        "-fallbackfee=0.0001",
        `-rpcuser=${RPC_USER}`,
        `-rpcpassword=${RPC_PASS}`,
        `-rpcport=${rpcPort}`,
        `-port=${p2pPort}`,
        "-rpcallowip=0.0.0.0/0",
        `-rpcbind=0.0.0.0:${rpcPort}`,
        "-printtoconsole=0",
      ],
      { stdio: "ignore" },
    )
    await waitForBitcoind(rpcBaseUrl)

    // Create miner wallet and mine 101 blocks so coinbase rewards are spendable
    await btcRpc(rpcBaseUrl, "createwallet", ["miner"])
    minerAddress = await btcRpc<string>(rpcBaseUrl, "getnewaddress", ["", "bech32"], "miner")
    await btcRpc<string[]>(rpcBaseUrl, "generatetoaddress", [101, minerAddress], "miner")

    const workerId = `btc_regtest_${process.env.VITEST_WORKER_ID ?? "1"}`
    testApp = await createE2eTestApp(workerId)
    dataSource = await createTestDataSource({ workerId })

    utxoAdapter = new UtxoAdapter({
      blockchain: Blockchain.Bitcoin,
      rpcUrl: `http://${RPC_USER}:${RPC_PASS}@127.0.0.1:${rpcPort}`,
      networkVariant: "regtest",
      requiredConfirmations: 2,
      feeRateSatPerVb: 10,
    })
    testApp.app.get(ChainAdapterRegistry).register(utxoAdapter)

    projectsService = testApp.app.get(ProjectsService)
    blockIndexer = testApp.app.get(BlockIndexerService)
    depositsService = testApp.app.get(DepositsService)
    withdrawalsService = testApp.app.get(WithdrawalsService)
    ledgerService = testApp.app.get(LedgerService)
  }, 45_000)

  beforeEach(async () => {
    await truncateAll(dataSource)

    const [user] = await testApp.database
      .insert(users)
      .values({ email: "btc-merchant@0xpay.test", passwordHash: "hash", role: Role.Normal })
      .returning()
    userId = user.id

    const project = await projectsService.create({
      userId,
      name: "Bitcoin Store",
      invoice: { tolerancePercent: 1, minPriceInUsd: 5 },
    })
    projectId = project.id
    projectSecret = project.secret
  })

  afterAll(async () => {
    await closeE2eTestApp(testApp)
    await dataSource?.destroy()
    try {
      execFileSync("docker", ["rm", "-f", containerName], { stdio: "ignore" })
    } catch {
      bitcoind?.kill("SIGTERM")
    }
  })

  it("indexes real regtest BTC deposit, enforces confirmation threshold, signs P2WPKH sweep, and reconciles", async () => {
    // 1. Create a 900 USD BTC invoice (~0.01 BTC at default rate $90,000)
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
        reference: "btc-order-1",
      }),
    })
    expect(invRes.status).toBe(200)
    const invoice = (await invRes.json()) as InvoiceResponse
    const depositAddress = invoice.address
    const depositWalletId = BigInt(invoice.walletId)

    expect(depositAddress.startsWith("bcrt1q")).toBe(true)
    expect(utxoAdapter.validateAddress(depositAddress)).toBe(true)

    // 2. Send 0.05 BTC from miner wallet and mine 1 block (below requiredConfirmations = 2)
    const heightBefore = await utxoAdapter.getHeight()
    const depositTxid = await btcRpc<string>(rpcBaseUrl, "sendtoaddress", [depositAddress, 0.05], "miner")
    await btcRpc<string[]>(rpcBaseUrl, "generatetoaddress", [1, minerAddress], "miner")

    await blockIndexer.scanChainOnce(Blockchain.Bitcoin, { startFromHeight: heightBefore + 1 })

    const [depositRow] = await testApp.database.select().from(deposits).where(eq(deposits.txid, depositTxid))
    expect(depositRow).toBeDefined()
    expect(BigInt(depositRow.amountMinor)).toBe(5_000_000n) // 0.05 BTC = 5,000,000 satoshis
    expect(depositRow.utxoData).toHaveLength(1)

    // At 1 confirmation (< 2), deposit MUST remain Pending and Ledger MUST remain 0n
    expect(await depositsService.checkAndAdvanceDeposit(depositRow.id)).toBe(DepositStatus.Pending)
    expect(
      await ledgerService.getWalletBalanceMinor(testApp.database, {
        walletId: depositWalletId,
        blockchain: Blockchain.Bitcoin,
        token: Token.BTC,
      }),
    ).toBe(0n)

    // 3. Mine 2nd confirmation block -> deposit confirms into Ledger and Invoice transitions to OverPaid
    await btcRpc<string[]>(rpcBaseUrl, "generatetoaddress", [1, minerAddress], "miner")
    expect(await depositsService.checkAndAdvanceDeposit(depositRow.id)).toBe(DepositStatus.Confirmed)

    const invAfter = (await (
      await fetch(`${testApp.url}/api/invoice/retrieve?id=${invoice.id}`)
    ).json()) as InvoiceResponse
    expect(invAfter.status).toBe(ChargeInvoiceStatus.OverPaid)

    expect(await utxoAdapter.getBalance(depositAddress)).toBe(5_000_000n)
    expect(
      await ledgerService.getWalletBalanceMinor(testApp.database, {
        walletId: depositWalletId,
        blockchain: Blockchain.Bitcoin,
        token: Token.BTC,
      }),
    ).toBe(5_000_000n)

    // 4. Sweep all BTC from depositWallet -> coldVaultAddress using WithdrawalsService (signs P2WPKH PSBT)
    const coldVaultAddress = await btcRpc<string>(rpcBaseUrl, "getnewaddress", ["vault", "bech32"], "miner")
    const sweep = await withdrawalsService.createSweep({
      userId,
      blockchain: Blockchain.Bitcoin,
      token: Token.BTC,
      recipient: coldVaultAddress,
      walletIds: [depositWalletId],
    })
    expect(sweep.transferIds).toHaveLength(1)

    const step1 = await withdrawalsService.executeSweepStep(sweep.transferIds[0])
    expect(step1).toBe(TransferExecutionStatus.Broadcasted)

    // Mine 2 blocks so sweep achieves requiredConfirmations = 2
    await btcRpc<string[]>(rpcBaseUrl, "generatetoaddress", [2, minerAddress], "miner")

    const step2 = await withdrawalsService.executeSweepStep(sweep.transferIds[0])
    expect(step2).toBe(TransferExecutionStatus.Completed)

    const [sweepRow] = await testApp.database
      .select()
      .from(withdrawalTransfers)
      .where(eq(withdrawalTransfers.id, sweep.transferIds[0]))
    expect(sweepRow.tx?.txid).toMatch(/^[0-9a-f]{64}$/)

    // 5. Reconcile: cold vault received swept satoshis, deposit wallet spent its UTXO, Ledger integrity is 100% ok
    const sweptAmount = BigInt(sweepRow.amountMinor)
    expect(sweptAmount).toBeGreaterThan(4_990_000n)
    expect(await utxoAdapter.getBalance(coldVaultAddress)).toBe(sweptAmount)
    expect(await utxoAdapter.getBalance(depositAddress)).toBe(0n)
    expect(
      await ledgerService.getWalletBalanceMinor(testApp.database, {
        walletId: depositWalletId,
        blockchain: Blockchain.Bitcoin,
        token: Token.BTC,
      }),
    ).toBe(0n)

    const integrity = await ledgerService.auditIntegrity()
    expect(integrity.ok).toBe(true)
    expect(integrity.unbalancedTransactions).toHaveLength(0)
    expect(integrity.balanceMismatches).toHaveLength(0)
    expect(integrity.negativeViolations).toHaveLength(0)
  }, 45_000)

  it("consolidates 3 separate BTC customer HD wallets into ONE single 3-input PSBT transaction on live regtest bitcoind", async () => {
    // 1. Allocate 3 distinct BTC deposit wallets (3 different chargeIds -> 3 different HD private keys)
    const createBtcWallet = async (reference: string) => {
      const res = await fetch(`${testApp.url}/api/charge/create`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: basicAuthHeader(projectId, projectSecret),
        },
        body: JSON.stringify({ reference, blockchains: [Blockchain.Bitcoin] }),
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as ChargeResponse
      const [wallet] = await testApp.database.select().from(chargeWallets).where(eq(chargeWallets.chargeId, body.id))
      return { walletId: wallet.id, address: wallet.address! }
    }

    const [w1, w2, w3] = await Promise.all([
      createBtcWallet("btc-cons-1"),
      createBtcWallet("btc-cons-2"),
      createBtcWallet("btc-cons-3"),
    ])

    // 2. Fund each wallet with a separate deposit (0.02 + 0.03 + 0.04 = 0.09 BTC = 9_000_000 sats)
    const heightBefore = await utxoAdapter.getHeight()
    const [tx1, tx2, tx3] = await Promise.all([
      btcRpc<string>(rpcBaseUrl, "sendtoaddress", [w1.address, 0.02], "miner"),
      btcRpc<string>(rpcBaseUrl, "sendtoaddress", [w2.address, 0.03], "miner"),
      btcRpc<string>(rpcBaseUrl, "sendtoaddress", [w3.address, 0.04], "miner"),
    ])
    await btcRpc<string[]>(rpcBaseUrl, "generatetoaddress", [2, minerAddress], "miner")
    await blockIndexer.scanChainOnce(Blockchain.Bitcoin, { startFromHeight: heightBefore + 1 })

    const depRows = await testApp.database
      .select()
      .from(deposits)
      .where(inArray(deposits.txid, [tx1, tx2, tx3]))
    expect(depRows).toHaveLength(3)
    for (const d of depRows) {
      expect(await depositsService.checkAndAdvanceDeposit(d.id)).toBe(DepositStatus.Confirmed)
    }

    // 3. Sweep all 3 wallets -> MUST consolidate into ONE single withdrawal_transfer and ONE on-chain tx!
    const coldVault = await btcRpc<string>(rpcBaseUrl, "getnewaddress", ["consolidated-vault", "bech32"], "miner")
    const sweep = await withdrawalsService.createSweep({
      userId,
      blockchain: Blockchain.Bitcoin,
      token: Token.BTC,
      recipient: coldVault,
      walletIds: [w1.walletId, w2.walletId, w3.walletId],
    })
    expect(sweep.transferIds).toHaveLength(1)

    expect(await withdrawalsService.executeSweepStep(sweep.transferIds[0])).toBe(TransferExecutionStatus.Broadcasted)
    await btcRpc<string[]>(rpcBaseUrl, "generatetoaddress", [2, minerAddress], "miner")
    expect(await withdrawalsService.executeSweepStep(sweep.transferIds[0])).toBe(TransferExecutionStatus.Completed)

    const [sweepRow] = await testApp.database
      .select()
      .from(withdrawalTransfers)
      .where(eq(withdrawalTransfers.id, sweep.transferIds[0]))
    expect(sweepRow.consolidationWallets).toHaveLength(3)
    expect(sweepRow.tx?.meta?.spentUtxos).toHaveLength(3)

    // 4. Inspect decoded on-chain Bitcoin transaction directly on bitcoind: 3 inputs, 1 output!
    const decodedTx = await btcRpc<{ vin: unknown[]; vout: unknown[] }>(rpcBaseUrl, "getrawtransaction", [
      sweepRow.tx!.txid,
      true,
    ])
    expect(decodedTx.vin).toHaveLength(3)
    expect(decodedTx.vout).toHaveLength(1)

    // 5. Exact on-chain & Ledger reconciliation across all 3 wallets + cold vault
    const sweptSats = BigInt(sweepRow.amountMinor)
    expect(sweptSats).toBeGreaterThan(8_990_000n)
    expect(await utxoAdapter.getBalance(coldVault)).toBe(sweptSats)

    for (const w of [w1, w2, w3]) {
      expect(await utxoAdapter.getBalance(w.address)).toBe(0n)
      expect(
        await ledgerService.getWalletBalanceMinor(testApp.database, {
          walletId: w.walletId,
          blockchain: Blockchain.Bitcoin,
          token: Token.BTC,
        }),
      ).toBe(0n)
    }

    expect((await ledgerService.auditIntegrity()).ok).toBe(true)
  }, 45_000)
})
