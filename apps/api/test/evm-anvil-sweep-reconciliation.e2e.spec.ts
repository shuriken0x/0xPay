import { ChainAdapterRegistry, EvmAdapter } from "@chains"
import { Blockchain, Token, TokenService } from "@share"
import { chargeWallets, deposits, users, withdrawalTransfers } from "@share/db/schema"
import { DepositStatus, Role, TransferExecutionStatus } from "@share/entities"
import type { ChargeResponse } from "@share/schemas"
import { eq } from "drizzle-orm"
import { spawn, type ChildProcess } from "node:child_process"
import net from "node:net"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { BlockIndexerService, DepositsService } from "../src/modules/deposits"
import { LedgerService } from "../src/modules/ledger"
import { ProjectsService } from "../src/modules/projects"
import { WithdrawalsService } from "../src/modules/treasury"
import { createTestDataSource, truncateAll, type TestDataSource } from "./helpers/data-source"
import { closeE2eTestApp, createE2eTestApp, type E2eTestApp } from "./helpers/e2e-app"

const ANVIL_ACCOUNT_0 = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266"
const COLD_VAULT = "0x000000000000000000000000000000000000dEaD"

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

describe("Live EVM (Anvil) Deposit -> Signed Sweep -> Exact On-Chain Reconciliation E2E", () => {
  let anvil: ChildProcess
  let anvilUrl: string
  let evmAdapter: EvmAdapter
  let testApp: E2eTestApp
  let dataSource: TestDataSource

  let projectsService: ProjectsService
  let blockIndexer: BlockIndexerService
  let depositsService: DepositsService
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

    const workerId = `evm_sweep_${process.env.VITEST_WORKER_ID ?? "1"}`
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
    withdrawalsService = testApp.app.get(WithdrawalsService)
    ledgerService = testApp.app.get(LedgerService)
  }, 30_000)

  beforeEach(async () => {
    await truncateAll(dataSource)

    const [user] = await testApp.database
      .insert(users)
      .values({ email: "sweep-merchant@0xpay.test", passwordHash: "hash", role: Role.Normal })
      .returning()
    userId = user.id

    const project = await projectsService.create({
      userId,
      name: "Sweep Store",
      invoice: { tolerancePercent: 1, minPriceInUsd: 1 },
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

  it("executes a full real ETH deposit -> signed sweep -> receipt finality -> fee refund -> exact Ledger === on-chain reconciliation", async () => {
    // 1. Allocate permanent Charge deposit address via v1 API
    const chargeRes = await fetch(`${testApp.url}/api/charge/create`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: basicAuthHeader(projectId, projectSecret),
      },
      body: JSON.stringify({ reference: "treasury-wallet", blockchains: [Blockchain.Ethereum] }),
    })
    expect(chargeRes.status).toBe(200)
    const charge = (await chargeRes.json()) as ChargeResponse
    const depositAddress = charge.addresses.ethereum!

    const [walletRow] = await testApp.database.select().from(chargeWallets).where(eq(chargeWallets.chargeId, charge.id))
    expect(walletRow).toBeDefined()

    // 2. Fund the deposit address with 2 ETH on Anvil and confirm into Ledger
    const depositWei = TokenService.toMinorUnits("2", { token: Token.ETH, blockchain: Blockchain.Ethereum })
    const startHeight = await evmAdapter.getHeight()
    const depositTxid = await rpcCall<string>(anvilUrl, "eth_sendTransaction", [
      {
        from: ANVIL_ACCOUNT_0,
        to: depositAddress,
        value: `0x${depositWei.toString(16)}`,
      },
    ])

    await blockIndexer.scanChainOnce(Blockchain.Ethereum, { startFromHeight: startHeight + 1 })
    const [depRow] = await testApp.database.select().from(deposits).where(eq(deposits.txid, depositTxid))
    expect(await depositsService.checkAndAdvanceDeposit(depRow.id)).toBe(DepositStatus.Confirmed)

    const recipientBalanceBefore = await evmAdapter.getBalance(COLD_VAULT, Token.ETH)

    // 3. Create ETH sweep via WithdrawalsService
    const sweep = await withdrawalsService.createSweep({
      userId,
      blockchain: Blockchain.Ethereum,
      token: Token.ETH,
      recipient: COLD_VAULT,
      walletIds: [walletRow.id],
    })
    expect(sweep.transferIds).toHaveLength(1)

    // 4. Execute step 1: claim -> derive HD key -> sign EIP-1559 tx -> broadcast to live Anvil
    const statusAfterBroadcast = await withdrawalsService.executeSweepStep(sweep.transferIds[0], 0)
    expect(statusAfterBroadcast).toBe(TransferExecutionStatus.Broadcasted)

    // 5. Execute step 2: verify real receipt finality -> settle Ledger + refund unused gas buffer
    const statusAfterFinality = await withdrawalsService.executeSweepStep(sweep.transferIds[0], 1)
    expect(statusAfterFinality).toBe(TransferExecutionStatus.Completed)

    const [completedTransfer] = await testApp.database
      .select()
      .from(withdrawalTransfers)
      .where(eq(withdrawalTransfers.id, sweep.transferIds[0]))
    expect(completedTransfer.status).toBe(TransferExecutionStatus.Completed)
    expect(completedTransfer.tx?.txid).toMatch(/^0x[0-9a-f]{64}$/)
    expect(completedTransfer.finishedAt).not.toBeNull()

    // 6. EXACT ON-CHAIN RECONCILIATION
    const sweptWei = BigInt(completedTransfer.amountMinor)
    const recipientBalanceAfter = await evmAdapter.getBalance(COLD_VAULT, Token.ETH)
    expect(recipientBalanceAfter - recipientBalanceBefore).toBe(sweptWei)

    const internalLedgerWei = await ledgerService.getWalletBalanceMinor(testApp.database, {
      walletId: walletRow.id,
      blockchain: Blockchain.Ethereum,
      token: Token.ETH,
    })
    const internalOnChainWei = await evmAdapter.getBalance(depositAddress, Token.ETH)

    // Because Ledger refunds unused gas buffer upon receipt finality, Ledger matches Anvil down to the exact wei!
    expect(internalLedgerWei).toBeGreaterThan(0n)
    expect(internalLedgerWei).toBe(internalOnChainWei)
    expect((await ledgerService.auditIntegrity()).ok).toBe(true)
  }, 30_000)
})
