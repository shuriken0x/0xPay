import { sql } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { closeE2eTestApp, createE2eTestApp, type E2eTestApp } from "../../test/helpers/e2e-app"
import { getTestDatabaseName } from "../../test/helpers/test-database"

describe("HTTP application", () => {
  let testApp: E2eTestApp

  beforeAll(async () => {
    testApp = await createE2eTestApp()
  })

  afterAll(async () => {
    await closeE2eTestApp(testApp)
  })

  it("serves health through the real AppModule", async () => {
    const response = await fetch(`${testApp.url}/health`)

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ status: "ok" })
    expect((await testApp.database.execute(sql`SELECT current_database() AS database`)).rows[0].database).toBe(
      getTestDatabaseName(),
    )
  })
})
