import { collectConsoleAndPageErrors, expectAccessible, expectNoHorizontalOverflow } from "../harness"
import { expect, test } from "../project/test"

test.describe("Landing page smoke & UX", () => {
  test("renders 0xPay overview cleanly with zero console errors, no overflow, and passes axe accessibility", async ({
    page,
  }) => {
    const errors = collectConsoleAndPageErrors(page)

    await page.goto("/")
    await expect(page.getByRole("heading", { name: "0xPay", level: 1 })).toBeVisible()
    await expect(page.getByRole("link", { name: "Open Admin Console" })).toBeVisible()
    await expect(page.getByRole("link", { name: "Admin Sign In" })).toBeVisible()

    await expectNoHorizontalOverflow(page)
    await expectAccessible(page)
    errors.assertClean()
  })
})
