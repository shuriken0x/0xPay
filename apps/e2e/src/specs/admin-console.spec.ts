import { Blockchain, FiatCurrency, Token } from "@share"
import { collectConsoleAndPageErrors, expectAccessible, expectNoHorizontalOverflow } from "../harness"
import { adminEmail, adminPassword } from "../project/config"
import { expect, test } from "../project/test"

test.describe("Admin Console SSR Auth + Session/JWT + DataTable end-to-end @desktop-only", () => {
  test("redirects unauthenticated SSR visits, signs in via Session+JWT, navigates DataTable pages, survives reload, and signs out", async ({
    page,
    request,
    baseURL,
  }) => {
    const errors = collectConsoleAndPageErrors(page)

    // 1. SSR guard in async AdminLayout immediately redirects unauthenticated /admin -> /sign-in
    await page.goto("/admin")
    await expect(page).toHaveURL(/\/sign-in/)
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible()
    await expectAccessible(page)

    // 2. Sign in via Session + JWT
    await page.getByLabel("Email").fill(adminEmail)
    await page.getByLabel("Password").fill(adminPassword)
    await page.getByRole("button", { name: "Sign in" }).click()

    await expect(page).toHaveURL(/\/admin$/)
    await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible()
    await expect(page.getByRole("heading", { name: "Double-Entry Ledger Integrity" })).toBeVisible()
    await expect(page.getByText("Balanced (0 violations)").first()).toBeVisible()
    await expectNoHorizontalOverflow(page)
    await expectAccessible(page)

    // 3. Navigate via sidebar to /admin/projects, create project, verify DataTable & URL search
    await page.getByRole("link", { name: "Projects", exact: true }).click()
    await expect(page).toHaveURL(/\/admin\/projects$/)
    await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible()

    await page.getByLabel("New Project Name").fill("Playwright Merchant")
    await page.getByRole("button", { name: "Create Project" }).click()

    await expect(page.getByText("Project created — copy the API secret now")).toBeVisible()
    const credentialText = (await page.locator("span.break-all").textContent())?.trim() ?? ""
    const [projectId, projectSecret] = credentialText.split(":")
    expect(projectId).toBeTruthy()
    expect(projectSecret).toBeTruthy()
    await expect(page.getByRole("link", { name: "Playwright Merchant" })).toBeVisible()

    // Test DataTable search & URL state sync
    await page.getByLabel("Search projects").fill("Playwright")
    await expect(page).toHaveURL(/filter=.*Playwright/)
    await expect(page.getByRole("link", { name: "Playwright Merchant" })).toBeVisible()

    // 4. Open project details page and update settings
    await page.getByRole("link", { name: "Playwright Merchant" }).click()
    await expect(page).toHaveURL(new RegExp(`/admin/projects/${projectId}$`))
    await page.getByLabel("Project Name").fill("Playwright Merchant Pro")
    await page.getByRole("button", { name: "Save Settings" }).click()
    await expect(page.getByText("Changes saved.")).toBeVisible()

    // 5. Create a live invoice via v1 Merchant API using Basic Auth
    const basicAuth = Buffer.from(`${projectId}:${projectSecret}`, "utf8").toString("base64")
    const createInvoiceRes = await request.post(`${baseURL}/api/invoice/create`, {
      headers: {
        Authorization: `Basic ${basicAuth}`,
        "Content-Type": "application/json",
      },
      data: {
        blockchain: Blockchain.Ethereum,
        token: Token.ETH,
        price: { amount: "50", currency: FiatCurrency.USD },
        reference: "e2e-order-101",
      },
    })
    expect(createInvoiceRes.status()).toBe(200)
    const invoice = (await createInvoiceRes.json()) as { id: string; address: string }
    expect(invoice.id).toBeTruthy()

    // 6. Navigate to /admin/invoices, filter by status & blockchain in DataTable, open hosted checkout
    await page.getByRole("link", { name: "Invoices", exact: true }).click()
    await expect(page).toHaveURL(/\/admin\/invoices$/)
    await page.getByLabel("Statuses").selectOption("pending")
    await page.getByLabel("Blockchains").selectOption(Blockchain.Ethereum)
    await expect(page.getByRole("link", { name: "Open" }).first()).toBeVisible()
    await expectAccessible(page)

    // 7. Verify SSR hydration + transparent JWT refresh after full reload with cleared localStorage token
    await page.evaluate(() => localStorage.removeItem("0xpay-access-token"))
    await page.reload()
    await expect(page).toHaveURL(/\/admin\/invoices/)
    await expect(page.getByRole("link", { name: "Open" }).first()).toBeVisible()

    // Open hosted checkout link and verify QR code + deposit details
    await page.getByRole("link", { name: "Open" }).first().click()
    await expect(page).toHaveURL(new RegExp(`/invoice/${invoice.id}$`))
    await expect(page.getByText("Hosted Checkout")).toBeVisible()
    await expect(page.getByText(invoice.address)).toBeVisible()
    await expect(page.getByText("pending", { exact: true })).toBeVisible()
    await expect(page.getByRole("img", { name: /Payment QR code/i })).toBeVisible()

    // 8. Verify operator console pages: Transactions, Treasury, Networks, Webhooks, Currency & Theme toggles, Ledger
    await page.goto("/admin/transactions")
    await expect(page.getByRole("heading", { name: "Transactions" })).toBeVisible()
    await expectAccessible(page)

    // Switch currency RUB -> EUR -> USD and toggle Dark -> Light theme
    await page.getByRole("button", { name: "₽ RUB" }).click()
    await expect(page.getByRole("button", { name: "₽ RUB" })).toHaveAttribute("aria-pressed", "true")
    await page.getByRole("button", { name: "€ EUR" }).click()
    await page.getByRole("button", { name: "$ USD" }).click()

    await page.getByRole("button", { name: "Switch to dark theme" }).click()
    await expectAccessible(page)
    await page.getByRole("button", { name: "Switch to light theme" }).click()

    await page.goto("/admin/treasury")
    await expect(page.getByRole("heading", { name: "Treasury & Forwarding" })).toBeVisible()
    await expectNoHorizontalOverflow(page)
    await expectAccessible(page)

    await page.goto("/admin/networks")
    await expect(page.getByRole("heading", { name: "Networks & Block Indexer" })).toBeVisible()
    await expect(page.getByRole("cell", { name: "Ethereum" })).toBeVisible()
    await expect(page.getByRole("cell", { name: "Bitcoin" })).toBeVisible()
    await expectAccessible(page)

    await page.goto("/admin/webhooks")
    await expect(page.getByRole("heading", { name: "Webhooks" })).toBeVisible()
    await expectAccessible(page)

    await page.goto("/admin/ledger")
    await expect(page.getByRole("heading", { name: "Double-Entry Ledger" })).toBeVisible()
    await page.getByRole("button", { name: "Sign Out" }).click()
    await expect(page).toHaveURL(/\/sign-in/)

    await page.goto("/admin")
    await expect(page).toHaveURL(/\/sign-in/)

    errors.assertClean()
  })
})
