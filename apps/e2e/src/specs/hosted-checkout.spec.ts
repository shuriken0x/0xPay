import { Blockchain, FiatCurrency, Token } from "@share"
import { collectConsoleAndPageErrors, expectAccessible, expectNoHorizontalOverflow } from "../harness"
import { adminEmail, adminPassword } from "../project/config"
import { expect, test } from "../project/test"

test.describe("Hosted Invoice Checkout", () => {
  test("displays live invoice details cleanly on desktop and mobile viewports", async ({ page, request, baseURL }) => {
    const errors = collectConsoleAndPageErrors(page)

    // Bootstrap project and invoice via Session+JWT auth
    const signInRes = await request.post(`${baseURL}/api/auth/sign-in`, {
      data: { email: adminEmail, password: adminPassword },
    })
    expect(signInRes.status()).toBe(200)
    const { accessToken } = (await signInRes.json()) as { accessToken: string }

    const createProjectRes = await request.post(`${baseURL}/api/admin/projects`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      data: { name: "Checkout Store" },
    })
    expect(createProjectRes.status()).toBe(200)
    const project = (await createProjectRes.json()) as { id: string; secret: string }

    const basicAuth = Buffer.from(`${project.id}:${project.secret}`, "utf8").toString("base64")
    const createInvoiceRes = await request.post(`${baseURL}/api/invoice/create`, {
      headers: { Authorization: `Basic ${basicAuth}` },
      data: {
        blockchain: Blockchain.TON,
        token: Token.GRAM,
        price: { amount: "25", currency: FiatCurrency.USD },
        reference: "ton-order-42",
      },
    })
    expect(createInvoiceRes.status()).toBe(200)
    const invoice = (await createInvoiceRes.json()) as { id: string; address: string; meta: { memo: string | null } }

    await page.goto(`/invoice/${invoice.id}`)
    await expect(page.getByText("Hosted Checkout")).toBeVisible()
    await expect(page.getByText(invoice.address)).toBeVisible()
    await expect(page.getByText("Deposit Address")).toBeVisible()
    await expect(page.getByText("Exact Crypto Amount")).toBeVisible()
    await expect(page.getByText("Expires in")).toBeVisible()
    if (invoice.meta.memo) {
      await expect(page.getByText("Required Memo / Destination Tag")).toBeVisible()
      await expect(page.getByText(invoice.meta.memo)).toBeVisible()
    }

    await expectNoHorizontalOverflow(page)
    await expectAccessible(page)
    errors.assertClean()
  })

  test("renders unavailable state for a non-existent invoice UUID", async ({ page }) => {
    await page.goto("/invoice/00000000-0000-4000-8000-000000000000")
    await expect(page.getByRole("heading", { name: "Invoice unavailable" })).toBeVisible()
    await expectNoHorizontalOverflow(page)
    await expectAccessible(page)
  })
})
