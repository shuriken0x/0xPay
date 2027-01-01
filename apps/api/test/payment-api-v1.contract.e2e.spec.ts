import { Blockchain, FiatCurrency, Token } from "@share"
import { deposits, users, webhookDeliveries, webhooks } from "@share/db/schema"
import { ChargeInvoiceStatus, DepositStatus, InvoiceEvent, Role, WebhookStatus, WebhookType } from "@share/entities"
import type { ChargeResponse, InvoiceResponse, WebhookEnvelope } from "@share/schemas"
import { eq } from "drizzle-orm"
import http from "node:http"
import type { AddressInfo } from "node:net"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { InvoicesService } from "../src/modules/invoices/invoices.service"
import { LedgerService } from "../src/modules/ledger"
import { ProjectsService } from "../src/modules/projects"
import { verifyWebhookSignature, WEBHOOK_SIGNATURE_HEADER, WebhooksService } from "../src/modules/webhooks"
import { createTestDataSource, type TestDataSource, truncateAll } from "./helpers/data-source"
import { closeE2eTestApp, createE2eTestApp, type E2eTestApp } from "./helpers/e2e-app"

interface CapturedWebhook {
  rawBody: Buffer
  signature: string | undefined
  envelope: WebhookEnvelope
}

function basicAuthHeader(id: string, secret: string): string {
  return `Basic ${Buffer.from(`${id}:${secret}`, "utf8").toString("base64")}`
}

describe("0xPay v1 Merchant API & Webhook contract (E2E)", () => {
  let testApp: E2eTestApp
  let dataSource: TestDataSource
  let projectsService: ProjectsService
  let invoicesService: InvoicesService
  let ledgerService: LedgerService
  let webhooksService: WebhooksService

  let receiverServer: http.Server
  let receiverUrl: string
  let receiverStatusCode = 200
  let capturedWebhooks: CapturedWebhook[] = []

  let userId: bigint
  let projectId: string
  let projectSecret: string

  beforeAll(async () => {
    receiverServer = http.createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on("data", (chunk: Buffer) => chunks.push(chunk))
      req.on("end", () => {
        const rawBody = Buffer.concat(chunks)
        const signatureHeader = req.headers[WEBHOOK_SIGNATURE_HEADER.toLowerCase()]
        capturedWebhooks.push({
          rawBody,
          signature: Array.isArray(signatureHeader) ? signatureHeader[0] : signatureHeader,
          envelope: JSON.parse(rawBody.toString("utf8")) as WebhookEnvelope,
        })
        res.statusCode = receiverStatusCode
        res.setHeader("Content-Type", "application/json")
        res.end(JSON.stringify({ ok: receiverStatusCode >= 200 && receiverStatusCode < 300 }))
      })
    })
    await new Promise<void>((resolve) => receiverServer.listen(0, "127.0.0.1", () => resolve()))
    const { port } = receiverServer.address() as AddressInfo
    receiverUrl = `http://127.0.0.1:${port}/webhook`

    const workerId = `v1_contract_${process.env.VITEST_WORKER_ID ?? "1"}`
    testApp = await createE2eTestApp(workerId)
    dataSource = await createTestDataSource({ workerId })
    projectsService = testApp.app.get(ProjectsService)
    invoicesService = testApp.app.get(InvoicesService)
    ledgerService = testApp.app.get(LedgerService)
    webhooksService = testApp.app.get(WebhooksService)
  })

  beforeEach(async () => {
    capturedWebhooks = []
    receiverStatusCode = 200
    await truncateAll(dataSource)

    const [user] = await testApp.database
      .insert(users)
      .values({ email: "merchant@0xpay.test", passwordHash: "hash", role: Role.Normal })
      .returning()
    userId = user.id

    const project = await projectsService.create({
      userId,
      name: "Demo Store",
      invoice: { tolerancePercent: 1, minPriceInUsd: 5 },
      webhook: {
        [WebhookType.Invoice]: {
          url: receiverUrl,
          events: [InvoiceEvent.Paid, InvoiceEvent.UnderPaid, InvoiceEvent.OverPaid, InvoiceEvent.Expired],
        },
      },
    })
    projectId = project.id
    projectSecret = project.secret
  })

  afterAll(async () => {
    await closeE2eTestApp(testApp)
    await dataSource?.destroy()
    await new Promise<void>((resolve, reject) => receiverServer?.close((err) => (err ? reject(err) : resolve())))
  })

  it("enforces Basic Auth and rejects banned users", async () => {
    const unauth = await fetch(`${testApp.url}/api/charge/create`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reference: null, blockchains: [Blockchain.Ethereum] }),
    })
    expect(unauth.status).toBe(401)

    const badSecret = await fetch(`${testApp.url}/api/charge/create`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: basicAuthHeader(projectId, "wrong".repeat(12)),
      },
      body: JSON.stringify({ reference: null, blockchains: [Blockchain.Ethereum] }),
    })
    expect(badSecret.status).toBe(401)

    await testApp.database.update(users).set({ banned: true }).where(eq(users.id, userId))

    const banned = await fetch(`${testApp.url}/api/charge/create`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: basicAuthHeader(projectId, projectSecret),
      },
      body: JSON.stringify({ reference: null, blockchains: [Blockchain.Ethereum] }),
    })
    expect(banned.status).toBe(403)
  })

  it("matches v1 Charge API create/retrieve contract and optional Idempotency-Key", async () => {
    const payload = {
      reference: "customer-42",
      blockchains: [Blockchain.Ethereum, Blockchain.Bitcoin, Blockchain.Solana, Blockchain.Tron],
    }

    const createRes = await fetch(`${testApp.url}/api/charge/create`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: basicAuthHeader(projectId, projectSecret),
        "Idempotency-Key": "idem-charge-1",
      },
      body: JSON.stringify(payload),
    })
    expect(createRes.status).toBe(200)
    const charge = (await createRes.json()) as ChargeResponse

    expect(charge.id).toBeTypeOf("string")
    expect(charge.reference).toBe("customer-42")
    expect(charge.memo).toMatch(/^\d+$/)
    expect(charge.projectId).toBe(projectId)
    expect(Object.keys(charge.addresses).sort()).toEqual(["bitcoin", "ethereum", "solana", "tron"])

    // Idempotent replay returns exact same charge
    const replayRes = await fetch(`${testApp.url}/api/charge/create`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: basicAuthHeader(projectId, projectSecret),
        "Idempotency-Key": "idem-charge-1",
      },
      body: JSON.stringify(payload),
    })
    expect(replayRes.status).toBe(200)
    expect(((await replayRes.json()) as ChargeResponse).id).toBe(charge.id)

    // Same key with a different payload returns 409
    const conflictRes = await fetch(`${testApp.url}/api/charge/create`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: basicAuthHeader(projectId, projectSecret),
        "Idempotency-Key": "idem-charge-1",
      },
      body: JSON.stringify({ reference: "different", blockchains: [Blockchain.Ethereum] }),
    })
    expect(conflictRes.status).toBe(409)

    // Retrieve matches exact Charge object
    const retrieveRes = await fetch(`${testApp.url}/api/charge/retrieve?id=${charge.id}`, {
      headers: { Authorization: basicAuthHeader(projectId, projectSecret) },
    })
    expect(retrieveRes.status).toBe(200)
    expect(await retrieveRes.json()).toEqual(charge)
  })

  it("matches v1 Invoice API contract, settles deposit into Ledger, and delivers signed HMAC-SHA256 webhook", async () => {
    const createRes = await fetch(`${testApp.url}/api/invoice/create`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: basicAuthHeader(projectId, projectSecret),
      },
      body: JSON.stringify({
        token: Token.USDT,
        blockchain: Blockchain.Ethereum,
        price: { amount: "500", currency: FiatCurrency.USD },
        reference: "order-99",
      }),
    })
    expect(createRes.status).toBe(200)
    const invoice = (await createRes.json()) as InvoiceResponse

    expect(invoice.status).toBe(ChargeInvoiceStatus.Pending)
    expect(invoice.token).toBe(Token.USDT)
    expect(invoice.blockchain).toBe(Blockchain.Ethereum)
    expect(invoice.address).toMatch(/^0x[0-9a-f]{40}$/)
    expect(invoice.pricing.fiat).toEqual({ amount: "500.00", currency: FiatCurrency.USD })
    expect(invoice.pricing.crypto.currency).toBe(Token.USDT)
    expect(invoice.totals.confirmed).toBe("0.000000")
    expect(invoice.meta.reference).toBe("order-99")
    expect(invoice.meta.tolerancePercent).toBe(1)

    // Public retrieve (hosted checkout) AND authenticated retrieve both work
    const publicRetrieve = await fetch(`${testApp.url}/api/invoice/retrieve?id=${invoice.id}`)
    expect(publicRetrieve.status).toBe(200)
    expect(await publicRetrieve.json()).toEqual(invoice)

    const authRetrieve = await fetch(`${testApp.url}/api/invoice/retrieve?id=${invoice.id}`, {
      headers: { Authorization: basicAuthHeader(projectId, projectSecret) },
    })
    expect(authRetrieve.status).toBe(200)
    expect(await authRetrieve.json()).toEqual(invoice)

    // Simulate confirmed 500 USDT deposit inside one atomic transaction (Ledger + Invoice + Webhook enqueue)
    const walletId = BigInt(invoice.walletId)
    const amountMinor = 500_000_000n
    const settledStatus = await testApp.database.transaction(async (tx) => {
      const [dep] = await tx
        .insert(deposits)
        .values({
          blockchain: Blockchain.Ethereum,
          txid: "0xpaidtx1",
          transferIndex: 0,
          walletId,
          userId,
          token: Token.USDT,
          contract: "0xdac17f958d2ee523a2206206994597c13d831ec7",
          fromAddress: "0x0000000000000000000000000000000000000099",
          toAddress: invoice.address,
          amountMinor: amountMinor.toString(),
          blockNumber: 100,
          status: DepositStatus.Confirmed,
          confirmedAt: new Date(),
        })
        .returning()

      await ledgerService.recordDepositConfirmation(tx, {
        depositId: dep.id,
        walletId,
        userId,
        blockchain: Blockchain.Ethereum,
        token: Token.USDT,
        amountMinor,
        txid: dep.txid,
      })

      return invoicesService.processDepositSettlementInTx(tx, {
        chargeId: invoice.id,
        deposit: dep,
        isReorg: false,
      })
    })

    expect(settledStatus).toBe(ChargeInvoiceStatus.Paid)
    expect(
      await ledgerService.getWalletBalanceMinor(testApp.database, {
        walletId,
        blockchain: Blockchain.Ethereum,
        token: Token.USDT,
      }),
    ).toBe(amountMinor)
    expect((await ledgerService.auditIntegrity()).ok).toBe(true)

    // Deliver the queued webhook and verify raw-body HMAC-SHA256 signature
    const [queuedWebhook] = await testApp.database.select().from(webhooks).where(eq(webhooks.projectId, projectId))
    expect(queuedWebhook.event).toBe(InvoiceEvent.Paid)

    await webhooksService.deliverOne(queuedWebhook.id)

    expect(capturedWebhooks).toHaveLength(1)
    const delivered = capturedWebhooks[0]
    expect(verifyWebhookSignature(delivered.rawBody, delivered.signature, projectSecret)).toBe(true)
    expect(delivered.envelope.id).toBe(queuedWebhook.id)
    expect(delivered.envelope.event).toBe(InvoiceEvent.Paid)
    expect(delivered.envelope.attempt).toBe(1)
    expect(delivered.envelope.data).toEqual({
      id: invoice.id,
      meta: { reference: "order-99" },
    })

    const [updatedWebhook] = await testApp.database.select().from(webhooks).where(eq(webhooks.id, queuedWebhook.id))
    expect(updatedWebhook.status).toBe(WebhookStatus.Delivered)
    const deliveryLogs = await testApp.database
      .select()
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.webhookId, queuedWebhook.id))
    expect(deliveryLogs).toHaveLength(1)
    expect(deliveryLogs[0].httpStatus).toBe(200)
  })

  it("expires invoices cleanly, keeps late payments opt-in, and retries failed webhook deliveries", async () => {
    const createRes = await fetch(`${testApp.url}/api/invoice/create`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: basicAuthHeader(projectId, projectSecret),
      },
      body: JSON.stringify({
        token: Token.USDT,
        blockchain: Blockchain.Ethereum,
        price: { amount: "100", currency: FiatCurrency.USD },
        reference: "late-order",
      }),
    })
    const invoice = (await createRes.json()) as InvoiceResponse

    // Simulate expiry past expiresAt
    const expired = await invoicesService.expireInvoice(invoice.id, new Date(Date.now() + 2 * 60 * 60 * 1000))
    expect(expired).toBe(true)

    // Receiver fails with 500 -> webhook transitions to retrying with recorded delivery log
    receiverStatusCode = 500
    const [expiredWebhook] = await testApp.database.select().from(webhooks).where(eq(webhooks.projectId, projectId))
    await webhooksService.deliverOne(expiredWebhook.id)

    const [retrying] = await testApp.database.select().from(webhooks).where(eq(webhooks.id, expiredWebhook.id))
    expect(retrying.status).toBe(WebhookStatus.Retrying)
    expect(retrying.attempts).toBe(1)
    expect(retrying.nextAttemptAt).not.toBeNull()

    // Late deposit while project is NOT subscribed to `invoice:payment:late` -> no late webhook created
    const walletId = BigInt(invoice.walletId)
    const [lateDep1] = await testApp.database
      .insert(deposits)
      .values({
        blockchain: Blockchain.Ethereum,
        txid: "0xlate1",
        transferIndex: 0,
        walletId,
        userId,
        token: Token.USDT,
        toAddress: invoice.address,
        amountMinor: "100000000",
        blockNumber: 200,
        status: DepositStatus.Confirmed,
        confirmedAt: new Date(),
      })
      .returning()

    const statusAfterLate1 = await testApp.database.transaction((tx) =>
      invoicesService.processDepositSettlementInTx(tx, {
        chargeId: invoice.id,
        deposit: lateDep1,
        isReorg: false,
      }),
    )
    expect(statusAfterLate1).toBe(ChargeInvoiceStatus.Expired)
    const webhooksBeforeOptIn = await testApp.database.select().from(webhooks).where(eq(webhooks.projectId, projectId))
    expect(webhooksBeforeOptIn).toHaveLength(1)

    // Now opt in to `invoice:payment:late` and verify late webhook is emitted and signed
    receiverStatusCode = 200
    capturedWebhooks = []
    await projectsService.updateWebhook(projectId, {
      [WebhookType.Invoice]: {
        url: receiverUrl,
        events: [InvoiceEvent.Expired, InvoiceEvent.LatePayment],
      },
    })

    const [lateDep2] = await testApp.database
      .insert(deposits)
      .values({
        blockchain: Blockchain.Ethereum,
        txid: "0xlate2",
        transferIndex: 0,
        walletId,
        userId,
        token: Token.USDT,
        toAddress: invoice.address,
        amountMinor: "50000000",
        blockNumber: 201,
        status: DepositStatus.Confirmed,
        confirmedAt: new Date(),
      })
      .returning()

    await testApp.database.transaction((tx) =>
      invoicesService.processDepositSettlementInTx(tx, {
        chargeId: invoice.id,
        deposit: lateDep2,
        isReorg: false,
      }),
    )

    const allWebhooks = await testApp.database.select().from(webhooks).where(eq(webhooks.projectId, projectId))
    const lateWebhook = allWebhooks.find((w) => w.event === InvoiceEvent.LatePayment)
    expect(lateWebhook).toBeDefined()

    await webhooksService.deliverOne(lateWebhook!.id)
    expect(capturedWebhooks).toHaveLength(1)
    expect(verifyWebhookSignature(capturedWebhooks[0].rawBody, capturedWebhooks[0].signature, projectSecret)).toBe(true)
    expect(capturedWebhooks[0].envelope.event).toBe(InvoiceEvent.LatePayment)
  })
})
