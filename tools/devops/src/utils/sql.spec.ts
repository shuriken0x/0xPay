import { describe, expect, it } from "vitest"
import type { Settings } from "../schema"
import { buildPsqlExecCommand, resolveSqlMode, wrapSqlForMode } from "./sql"

const mockConfig = {
  postgres: {
    host: "postgres",
    port: 5432,
    user: "0xpay'user",
    password: "p@ss'word!",
    db: "0xpay'db",
  },
} as Settings

describe("resolveSqlMode", () => {
  it("defaults to read-only when no flags are provided", () => {
    expect(resolveSqlMode({})).toBe("read-only")
  })

  it("returns the requested mode when exactly one flag is set", () => {
    expect(resolveSqlMode({ readOnly: true })).toBe("read-only")
    expect(resolveSqlMode({ dryRun: true })).toBe("dry-run")
    expect(resolveSqlMode({ apply: true })).toBe("apply")
  })

  it("throws when more than one mode flag is provided", () => {
    expect(() => resolveSqlMode({ readOnly: true, dryRun: true })).toThrow(
      "Specify at most one of --read-only, --dry-run, or --apply",
    )
    expect(() => resolveSqlMode({ dryRun: true, apply: true })).toThrow(
      "Specify at most one of --read-only, --dry-run, or --apply",
    )
    expect(() => resolveSqlMode({ readOnly: true, dryRun: true, apply: true })).toThrow(
      "Specify at most one of --read-only, --dry-run, or --apply",
    )
  })
})

describe("wrapSqlForMode", () => {
  it("throws on empty or whitespace-only SQL", () => {
    expect(() => wrapSqlForMode("", "read-only")).toThrow("SQL input must not be empty")
    expect(() => wrapSqlForMode("   \n\t  ", "dry-run")).toThrow("SQL input must not be empty")
    expect(() => wrapSqlForMode("   ", "apply")).toThrow("SQL input must not be empty")
  })

  it("wraps SQL in READ ONLY transaction with ROLLBACK for read-only mode", () => {
    expect(wrapSqlForMode("  SELECT 1;  ", "read-only")).toBe("BEGIN TRANSACTION READ ONLY;\nSELECT 1;\nROLLBACK;\n")
  })

  it("rejects attempts to override read-only transaction mode", () => {
    expect(() => wrapSqlForMode("SET TRANSACTION READ WRITE; DELETE FROM users;", "read-only")).toThrow(
      "Cannot override read-only transaction mode in --read-only SQL",
    )
    expect(() => wrapSqlForMode("SET default_transaction_read_only = off;", "read-only")).toThrow(
      "Cannot override read-only transaction mode in --read-only SQL",
    )
  })

  it("wraps SQL in BEGIN / ROLLBACK for dry-run mode", () => {
    expect(wrapSqlForMode("UPDATE t SET a = 1;", "dry-run")).toBe("BEGIN;\nUPDATE t SET a = 1;\nROLLBACK;\n")
  })

  it("wraps SQL in BEGIN / COMMIT for apply mode", () => {
    expect(wrapSqlForMode("UPDATE t SET a = 1;", "apply")).toBe("BEGIN;\nUPDATE t SET a = 1;\nCOMMIT;\n")
  })
})

describe("buildPsqlExecCommand", () => {
  it("includes PGOPTIONS read-only setting and single-quoted credentials in read-only mode", () => {
    const cmd = buildPsqlExecCommand(mockConfig, "read-only")

    expect(cmd).toBe(
      "docker compose exec -T -e PGPASSWORD='p@ss'\\''word!' -e PGOPTIONS='-c default_transaction_read_only=on' postgres psql -U '0xpay'\\''user' -d '0xpay'\\''db' -v ON_ERROR_STOP=1",
    )
  })

  it("omits PGOPTIONS in dry-run and apply modes", () => {
    const dryRunCmd = buildPsqlExecCommand(mockConfig, "dry-run")
    const applyCmd = buildPsqlExecCommand(mockConfig, "apply")

    expect(dryRunCmd).toBe(
      "docker compose exec -T -e PGPASSWORD='p@ss'\\''word!' postgres psql -U '0xpay'\\''user' -d '0xpay'\\''db' -v ON_ERROR_STOP=1",
    )
    expect(applyCmd).toBe(dryRunCmd)
    expect(dryRunCmd).not.toContain("PGOPTIONS")
  })
})
