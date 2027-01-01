import { Blockchain, Token } from "@share"
import { InvoiceEvent, Role, WebhookType } from "@share/entities"
import crypto from "node:crypto"
import http from "node:http"
import type { AddressInfo } from "node:net"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { settingsConfig } from "../src/config/settings.config"
import type { Settings } from "../src/config/settings.loader"
import { AuthService } from "../src/modules/auth"
import { createTestDataSource, type TestDataSource, truncateAll } from "./helpers/data-source"
import { closeE2eTestApp, createE2eTestApp, type E2eTestApp } from "./helpers/e2e-app"

describe("Auth (Session + JWT) & Paginated Admin API (E2E)", () => {
  let testApp: E2eTestApp
  let dataSource: TestDataSource

  beforeAll(async () => {
    const workerId = `admin_api_${process.env.VITEST_WORKER_ID ?? "1"}`
    testApp = await createE2eTestApp(workerId)
    dataSource = await createTestDataSource({ workerId })
  })

  beforeEach(async () => {
    await truncateAll(dataSource)
    await testApp.app.get(AuthService).ensureInitialAdmin()
  })

  afterAll(async () => {
    await closeE2eTestApp(testApp)
    await dataSource?.destroy()
  })

  it("authenticates via session + HS256 JWT, refreshes token by cookie, resolves SSR session user, and serves paginated admin tables", async () => {
    const settings = testApp.app.get<Settings>(settingsConfig.KEY)

    // 1. Unauthenticated requests are rejected; SSR helper returns null
    const unauthRes = await fetch(`${testApp.url}/api/admin/overview`)
    expect(unauthRes.status).toBe(401)

    const anonSsrRes = await fetch(`${testApp.url}/api/auth/get-me-by-session`)
    expect(anonSsrRes.status).toBe(200)
    expect(await anonSsrRes.json()).toBeNull()

    // 2. Sign in -> establishes httpOnly session cookie AND issues HS256 JWT accessToken
    const signInRes = await fetch(`${testApp.url}/api/auth/sign-in`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: settings.api.user,
        password: settings.api.password,
        rememberMe: true,
      }),
    })
    expect(signInRes.status).toBe(200)
    const signInBody = (await signInRes.json()) as {
      accessToken: string
      user: { id: string; email: string; role: string }
    }
    expect(signInBody.user.role).toBe(Role.Admin)
    expect(signInBody.accessToken.split(".")).toHaveLength(3)

    const cookieHeader = signInRes.headers
      .getSetCookie()
      .map((item) => item.split(";")[0])
      .join("; ")
    expect(cookieHeader.length).toBeGreaterThan(0)

    // 3. SSR session lookup returns the authenticated admin user
    const ssrRes = await fetch(`${testApp.url}/api/auth/get-me-by-session`, {
      headers: { Cookie: cookieHeader },
    })
    expect(ssrRes.status).toBe(200)
    const ssrUser = (await ssrRes.json()) as { email: string; role: string }
    expect(ssrUser.email).toBe(settings.api.user.toLowerCase())
    expect(ssrUser.role).toBe(Role.Admin)

    // 4. Refresh token endpoint issues a fresh JWT from the session cookie
    const refreshRes = await fetch(`${testApp.url}/api/auth/refresh-token`, {
      method: "POST",
      headers: { Cookie: cookieHeader },
    })
    expect(refreshRes.status).toBe(200)
    const refreshBody = (await refreshRes.json()) as { accessToken: string }
    const bearer = `Bearer ${refreshBody.accessToken}`

    // 5. Admin API requires Bearer JWT (cookie alone is rejected on protected API endpoints)
    const cookieOnlyRes = await fetch(`${testApp.url}/api/admin/overview`, {
      headers: { Cookie: cookieHeader },
    })
    expect(cookieOnlyRes.status).toBe(401)

    const overviewRes = await fetch(`${testApp.url}/api/admin/overview?currency=RUB`, {
      headers: { Authorization: bearer },
    })
    expect(overviewRes.status).toBe(200)
    const overview = (await overviewRes.json()) as {
      currency: string
      totalBalanceFiat: string
      counts: { projects: number }
      ledgerIntegrity: { ok: boolean }
    }
    expect(overview.currency).toBe("RUB")
    expect(overview.totalBalanceFiat).toBe("0.00")
    expect(overview.ledgerIntegrity.ok).toBe(true)
    expect(overview.counts.projects).toBe(0)

    const pricesRes = await fetch(`${testApp.url}/api/currency-converter/prices`)
    expect(pricesRes.status).toBe(200)
    const pricesBody = (await pricesRes.json()) as { prices: Record<string, Record<string, string>> }
    expect(Number(pricesBody.prices.ETH.USD)).toBeGreaterThan(0)
    expect(Number(pricesBody.prices.ETH.RUB)).toBeGreaterThan(0)
    expect(Number(pricesBody.prices.ETH.EUR)).toBeGreaterThan(0)

    // 6. Create, list (paginated + search), retrieve, and update project
    const createProjectRes = await fetch(`${testApp.url}/api/admin/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: bearer },
      body: JSON.stringify({ name: "Portfolio Store", tolerancePercent: 2, minPriceInUsd: 5 }),
    })
    expect(createProjectRes.status).toBe(200)
    const createdProject = (await createProjectRes.json()) as { id: string; name: string; secret?: string }
    expect(createdProject.name).toBe("Portfolio Store")
    expect(createdProject.secret?.length).toBeGreaterThan(16)

    const listProjectsRes = await fetch(
      `${testApp.url}/api/admin/projects?page=1&limit=10&search=Portfolio&sortField=name&sortOrder=ASC`,
      { headers: { Authorization: bearer } },
    )
    expect(listProjectsRes.status).toBe(200)
    const projectPage = (await listProjectsRes.json()) as {
      items: Array<{ id: string; secret?: string; secretPreview: string }>
      meta: { totalItems: number; currentPage: number; totalPages: number }
    }
    expect(projectPage.items).toHaveLength(1)
    expect(projectPage.meta.totalItems).toBe(1)
    expect(projectPage.items[0].secret).toBeUndefined()
    expect(projectPage.items[0].secretPreview).toContain("...")

    const patchRes = await fetch(`${testApp.url}/api/admin/projects/${createdProject.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: bearer },
      body: JSON.stringify({ name: "Updated Store", tolerancePercent: 3 }),
    })
    expect(patchRes.status).toBe(200)
    const patched = (await patchRes.json()) as { name: string; invoice: { tolerancePercent: number } }
    expect(patched.name).toBe("Updated Store")
    expect(patched.invoice.tolerancePercent).toBe(3)

    // 6b. Test Webhook delivery with HMAC-SHA256 verification against ephemeral local HTTP server
    const receivedRequests: Array<{ body: string; signature: string | undefined }> = []
    const receiver = http.createServer((req, res) => {
      let body = ""
      req.on("data", (chunk: Buffer) => {
        body += chunk.toString("utf8")
      })
      req.on("end", () => {
        receivedRequests.push({
          body,
          signature: req.headers["x-webhook-signature"] as string | undefined,
        })
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ received: true }))
      })
    })
    await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve))
    try {
      const port = (receiver.address() as AddressInfo).port
      const hookUrl = `http://127.0.0.1:${port}/webhook/invoice`

      const saveHookRes = await fetch(`${testApp.url}/api/admin/projects/${createdProject.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: bearer },
        body: JSON.stringify({
          webhook: {
            [WebhookType.Invoice]: {
              url: hookUrl,
              events: [InvoiceEvent.Paid, InvoiceEvent.LatePayment],
            },
          },
        }),
      })
      expect(saveHookRes.status).toBe(200)

      const testHookRes = await fetch(`${testApp.url}/api/admin/projects/${createdProject.id}/test-webhook`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: bearer },
        body: JSON.stringify({ type: WebhookType.Invoice }),
      })
      expect(testHookRes.status).toBe(200)
      const testHookBody = (await testHookRes.json()) as {
        ok: boolean
        httpStatus: number
        signature: string
      }
      expect(testHookBody.ok).toBe(true)
      expect(testHookBody.httpStatus).toBe(200)
      expect(receivedRequests).toHaveLength(1)

      const expectedSig = crypto
        .createHmac("sha256", createdProject.secret!)
        .update(receivedRequests[0].body)
        .digest("hex")
      expect(receivedRequests[0].signature).toBe(expectedSig)
      expect(testHookBody.signature).toBe(expectedSig)
    } finally {
      await new Promise<void>((resolve) => receiver.close(() => resolve()))
    }

    // 6c. Treasury settings CRUD, run-forwarding, Networks status, and Deposits list
    const saveTreasuryRes = await fetch(`${testApp.url}/api/admin/treasury/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: bearer },
      body: JSON.stringify({
        coldWallets: { [Blockchain.Ethereum]: "0x1111111111111111111111111111111111111111" },
        forwarding: {
          [Blockchain.Ethereum]: {
            [Token.ETH]: {
              enabled: true,
              minWalletBalanceInUsd: "25",
              minTotalBalanceInUsd: "100",
              maxFeePercent: 10,
            },
          },
        },
      }),
    })
    expect(saveTreasuryRes.status).toBe(200)

    const getTreasuryRes = await fetch(`${testApp.url}/api/admin/treasury/settings`, {
      headers: { Authorization: bearer },
    })
    expect(getTreasuryRes.status).toBe(200)
    const treasury = (await getTreasuryRes.json()) as {
      coldWallets: Record<string, string>
      forwarding: Record<string, Record<string, { enabled: boolean; maxFeePercent?: number }>>
    }
    expect(treasury.coldWallets[Blockchain.Ethereum]).toBe("0x1111111111111111111111111111111111111111")
    expect(treasury.forwarding[Blockchain.Ethereum]?.[Token.ETH]?.maxFeePercent).toBe(10)

    const runForwardingRes = await fetch(`${testApp.url}/api/admin/treasury/run-forwarding`, {
      method: "POST",
      headers: { Authorization: bearer },
    })
    expect(runForwardingRes.status).toBe(200)
    expect(Array.isArray(await runForwardingRes.json())).toBe(true)

    const networksRes = await fetch(`${testApp.url}/api/admin/networks`, {
      headers: { Authorization: bearer },
    })
    expect(networksRes.status).toBe(200)
    const networks = (await networksRes.json()) as Array<{ blockchain: string }>
    expect(networks).toHaveLength(Object.values(Blockchain).length)

    const depositsRes = await fetch(`${testApp.url}/api/admin/deposits?page=1&limit=10`, {
      headers: { Authorization: bearer },
    })
    expect(depositsRes.status).toBe(200)
    const depositsPage = (await depositsRes.json()) as { items: unknown[]; meta: { totalItems: number } }
    expect(depositsPage.items).toEqual([])
    expect(depositsPage.meta.totalItems).toBe(0)

    // 7. Sign out destroys session cookie -> refresh-token fails with 401
    const signOutRes = await fetch(`${testApp.url}/api/auth/sign-out`, {
      method: "POST",
      headers: { Cookie: cookieHeader },
    })
    expect(signOutRes.status).toBe(200)

    const refreshAfterSignOut = await fetch(`${testApp.url}/api/auth/refresh-token`, {
      method: "POST",
      headers: { Cookie: cookieHeader },
    })
    expect(refreshAfterSignOut.status).toBe(401)
  })
})
