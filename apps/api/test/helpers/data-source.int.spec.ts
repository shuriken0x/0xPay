import { describe, expect, it } from "vitest"
import { ConfigService } from "../../src/config/config.service"
import { createTestDataSource } from "./data-source"

describe("test database", () => {
  it("NODE_ENV=test points at <db>_test, never the development database", () => {
    expect(ConfigService.isTestDatabase(ConfigService.getConfig().postgres.db)).toBe(true)
    expect(ConfigService.testDatabaseName("db")).toBe("db_test")
    expect(ConfigService.testDatabaseName("db_test")).toBe("db_test")
    expect(ConfigService.testDatabaseName("db", 2)).toBe("db_test_2")
    expect(ConfigService.isTestDatabase("db_test_2")).toBe(true)
  })

  it("refuses a DataSource for a database that is not a test one", async () => {
    await expect(createTestDataSource({ database: "db" } as never)).rejects.toThrow(/not a test database/)
  })
})
