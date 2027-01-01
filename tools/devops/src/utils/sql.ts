import type { Settings } from "../schema"
import { shellSingleQuote } from "./shell"

export type SqlMode = "read-only" | "dry-run" | "apply"

export function resolveSqlMode(opts: { readOnly?: boolean; dryRun?: boolean; apply?: boolean }): SqlMode {
  const count = [opts.readOnly, opts.dryRun, opts.apply].filter(Boolean).length
  if (count > 1) {
    throw new Error("Specify at most one of --read-only, --dry-run, or --apply")
  }
  if (opts.apply) {
    return "apply"
  }
  if (opts.dryRun) {
    return "dry-run"
  }
  return "read-only"
}

export function wrapSqlForMode(sql: string, mode: SqlMode): string {
  const trimmed = sql.trim()
  if (trimmed.length === 0) {
    throw new Error("SQL input must not be empty")
  }

  if (mode === "read-only") {
    if (/\b(?:read\s+write|default_transaction_read_only)\b/i.test(trimmed)) {
      throw new Error("Cannot override read-only transaction mode in --read-only SQL")
    }
    return `BEGIN TRANSACTION READ ONLY;\n${trimmed}\nROLLBACK;\n`
  }

  if (mode === "dry-run") {
    return `BEGIN;\n${trimmed}\nROLLBACK;\n`
  }

  return `BEGIN;\n${trimmed}\nCOMMIT;\n`
}

export function buildPsqlExecCommand(config: Settings, mode: SqlMode): string {
  const envParts = [`-e PGPASSWORD=${shellSingleQuote(config.postgres.password)}`]
  if (mode === "read-only") {
    envParts.push(`-e PGOPTIONS=${shellSingleQuote("-c default_transaction_read_only=on")}`)
  }

  return [
    "docker compose exec -T",
    ...envParts,
    "postgres psql",
    `-U ${shellSingleQuote(config.postgres.user)}`,
    `-d ${shellSingleQuote(config.postgres.db)}`,
    "-v ON_ERROR_STOP=1",
  ].join(" ")
}
