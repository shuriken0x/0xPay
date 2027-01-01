import { ChainAdapterRegistry, EvmAdapter } from "@chains"
import { Blockchain, Token, TokenService } from "@share"
import { deposits, users, webhooks } from "@share/db/schema"
import { ChargeInvoiceStatus, DepositStatus, InvoiceEvent, Role, WebhookType } from "@share/entities"
import type { InvoiceResponse } from "@share/schemas"
import { eq } from "drizzle-orm"
import { spawn, type ChildProcess } from "node:child_process"
import net from "node:net"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { BlockIndexerService, DepositsService } from "../src/modules/deposits"
import { LedgerService } from "../src/modules/ledger"
import { ProjectsService } from "../src/modules/projects"
import { createTestDataSource, truncateAll, type TestDataSource } from "./helpers/data-source"
import { closeE2eTestApp, createE2eTestApp, type E2eTestApp } from "./helpers/e2e-app"

const ANVIL_FUNDED_ACCOUNT_0 = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266"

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

describe("Live EVM (Anvil) Deposit, Confirmation, Reorg & Reconciliation E2E", () => {
  let anvil: ChildProcess
  let anvilUrl: string
  let evmAdapter: EvmAdapter
  let testApp: E2eTestApp
  let dataSource: TestDataSource

  let projectsService: ProjectsService
  let blockIndexer: BlockIndexerService
  let depositsService: DepositsService
  let ledgerService: LedgerService

  let projectId: string
  let projectSecret: string

  beforeAll(async () => {
    const port = await getFreePort()
    anvilUrl = `http://127.0.0.1:${port}`
    anvil = spawn("anvil", ["--host", "127.0.0.1", "--port", String(port), "--chain-id", "31337", "--silent"], {
      stdio: "ignore",
    })
    await waitForAnvil(anvilUrl)

    const workerId = `evm_anvil_${process.env.VITEST_WORKER_ID ?? "1"}`
    testApp = await createE2eTestApp(workerId)
    dataSource = await createTestDataSource({ workerId })

    evmAdapter = new EvmAdapter({
      blockchain: Blockchain.Ethereum,
      rpcUrl: anvilUrl,
      requiredConfirmations: 2,
    })
    testApp.app.get(ChainAdapterRegistry).register(evmAdapter)

    projectsService = testApp.app.get(ProjectsService)
    blockIndexer = testApp.app.get(BlockIndexerService)
    depositsService = testApp.app.get(DepositsService)
    ledgerService = testApp.app.get(LedgerService)
  }, 30_000)

  beforeEach(async () => {
    await truncateAll(dataSource)

    const [user] = await testApp.database
      .insert(users)
      .values({ email: "anvil-merchant@0xpay.test", passwordHash: "hash", role: Role.Normal })
      .returning()

    const project = await projectsService.create({
      userId: user.id,
      name: "Anvil Store",
      invoice: { tolerancePercent: 1, minPriceInUsd: 1 },
      webhook: {
        [WebhookType.Invoice]: {
          url: "http://127.0.0.1:1/unused",
          events: [
            InvoiceEvent.PendingPayment,
            InvoiceEvent.ConfirmedPayment,
            InvoiceEvent.FailedPayment,
            InvoiceEvent.Paid,
          ],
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

  it("indexes real Anvil deposit, enforces confirmations, reconciles Ledger === on-chain, and reverses cleanly on real reorg", async () => {
    // 1. Create Invoice priced at 1 ETH via real HTTP v1 API
    const createRes = await fetch(`${testApp.url}/api/invoice/create`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: basicAuthHeader(projectId, projectSecret),
      },
      body: JSON.stringify({
        token: Token.ETH,
        blockchain: Blockchain.Ethereum,
        price: { amount: "1", currency: Token.ETH },
        reference: "anvil-order-1",
      }),
    })
    expect(createRes.status).toBe(200)
    const invoice = (await createRes.json()) as InvoiceResponse
    expect(evmAdapter.validateAddress(invoice.address)).toBe(true)

    const walletId = BigInt(invoice.walletId)
    const expectedWei = TokenService.toMinorUnits("1", { token: Token.ETH, blockchain: Blockchain.Ethereum })

    // 2. Snapshot Anvil before the deposit so we can trigger a REAL blockchain reorg later
    const startHeight = await evmAdapter.getHeight()
    const snapshotId = await rpcCall<string>(anvilUrl, "evm_snapshot")

    // 3. Broadcast real 1 ETH deposit on Anvil
    const txHash = await rpcCall<string>(anvilUrl, "eth_sendTransaction", [
      {
        from: ANVIL_FUNDED_ACCOUNT_0,
        to: invoice.address,
        value: `0x${expectedWei.toString(16)}`,
      },
    ])
    expect(txHash).toMatch(/^0x[0-9a-f]{64}$/)

    // 4. Scan blocks -> detects deposit as Pending (never credits Ledger before requiredConfirmations)
    const scanResult = await blockIndexer.scanChainOnce(Blockchain.Ethereum, {
      startFromHeight: startHeight + 1,
    })
    expect(scanResult).not.toBeNull()
    expect(scanResult!.depositsCreated).toBe(1)

    const [depositRow] = await testApp.database.select().from(deposits).where(eq(deposits.txid, txHash))
    expect(depositRow).toBeDefined()
    expect(depositRow.status).toBe(DepositStatus.Pending)
    expect(BigInt(depositRow.amountMinor)).toBe(expectedWei)

    // With only 1 confirmation (< requiredConfirmations=2), deposit MUST stay Pending and Ledger MUST remain 0
    const statusAt1Conf = await depositsService.checkAndAdvanceDeposit(depositRow.id, 0)
    expect(statusAt1Conf).toBe(DepositStatus.Pending)
    expect(
      await ledgerService.getWalletBalanceMinor(testApp.database, {
        walletId,
        blockchain: Blockchain.Ethereum,
        token: Token.ETH,
      }),
    ).toBe(0n)

    // 5. Mine 1 more block on Anvil -> reaches 2 confirmations -> credits Ledger & settles Invoice as Paid
    await rpcCall(anvilUrl, "evm_mine")
    const statusAt2Conf = await depositsService.checkAndAdvanceDeposit(depositRow.id, 1)
    expect(statusAt2Conf).toBe(DepositStatus.Confirmed)

    const ledgerBalanceAfterConfirm = await ledgerService.getWalletBalanceMinor(testApp.database, {
      walletId,
      blockchain: Blockchain.Ethereum,
      token: Token.ETH,
    })
    const onChainBalanceAfterConfirm = await evmAdapter.getBalance(invoice.address, Token.ETH)

    // Exact on-chain reconciliation + mathematical double-entry integrity check
    expect(ledgerBalanceAfterConfirm).toBe(expectedWei)
    expect(ledgerBalanceAfterConfirm).toBe(onChainBalanceAfterConfirm)
    expect((await ledgerService.auditIntegrity()).ok).toBe(true)

    // Verify Invoice HTTP Retrieve reflects Paid state and confirmed totals
    const paidInvoiceRes = await fetch(`${testApp.url}/api/invoice/retrieve?id=${invoice.id}`)
    const paidInvoice = (await paidInvoiceRes.json()) as InvoiceResponse
    expect(paidInvoice.status).toBe(ChargeInvoiceStatus.Paid)
    expect(paidInvoice.totals.confirmed).toBe("1.000000000000000000")
    expect(paidInvoice.totals.remaining).toBe("0.000000000000000000")

    // 6. Trigger a REAL Anvil chain reorganization back to pre-deposit snapshot!
    const reverted = await rpcCall<boolean>(anvilUrl, "evm_revert", [snapshotId])
    expect(reverted).toBe(true)

    const statusAfterReorg = await depositsService.checkAndAdvanceDeposit(depositRow.id, 2)
    expect(statusAfterReorg).toBe(DepositStatus.Orphaned)

    const ledgerBalanceAfterReorg = await ledgerService.getWalletBalanceMinor(testApp.database, {
      walletId,
      blockchain: Blockchain.Ethereum,
      token: Token.ETH,
    })
    const onChainBalanceAfterReorg = await evmAdapter.getBalance(invoice.address, Token.ETH)

    expect(ledgerBalanceAfterReorg).toBe(0n)
    expect(onChainBalanceAfterReorg).toBe(0n)
    expect((await ledgerService.auditIntegrity()).ok).toBe(true)

    // Invoice returns to Pending and emits payment:failed webhook
    const reorgInvoiceRes = await fetch(`${testApp.url}/api/invoice/retrieve?id=${invoice.id}`)
    const reorgInvoice = (await reorgInvoiceRes.json()) as InvoiceResponse
    expect(reorgInvoice.status).toBe(ChargeInvoiceStatus.Pending)
    expect(reorgInvoice.txs[0]?.status).toBe("failed")

    const emittedEvents = (
      await testApp.database.select({ event: webhooks.event }).from(webhooks).where(eq(webhooks.projectId, projectId))
    ).map((w) => w.event)

    expect(emittedEvents).toContain(InvoiceEvent.PendingPayment)
    expect(emittedEvents).toContain(InvoiceEvent.ConfirmedPayment)
    expect(emittedEvents).toContain(InvoiceEvent.Paid)
    expect(emittedEvents).toContain(InvoiceEvent.FailedPayment)
  }, 30_000)
})
