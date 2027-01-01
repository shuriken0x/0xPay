import yaml from "js-yaml"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import type { PgConnectionConfig } from "../harness"

interface DevSettings {
  project?: { name?: string }
  postgres: {
    host: string
    port: number
    db: string
    user: string
    password: string
  }
  redis: {
    host: string
    port: number
    db: number
  }
  api: {
    user: string
    password: string
    sessionSecret: string
    jwtPrivateKey: string
  }
}

const currentDir = path.dirname(fileURLToPath(import.meta.url))
export const repoRoot = path.resolve(currentDir, "../../../..")
export const apiDir = path.join(repoRoot, "apps/api")
export const webDir = path.join(repoRoot, "apps/web")
export const migrationsFolder = path.join(apiDir, "src/db/migrations/drizzle")

const settingsPath = process.env.DEV_SETTINGS_FILE
  ? path.resolve(repoRoot, process.env.DEV_SETTINGS_FILE)
  : path.join(repoRoot, "dev-settings.yaml")

if (!fs.existsSync(settingsPath)) {
  throw new Error(`Settings file not found at ${settingsPath}. Set DEV_SETTINGS_FILE or create dev-settings.yaml.`)
}

const rawSettings = yaml.load(fs.readFileSync(settingsPath, "utf8")) as DevSettings

export const projectName = rawSettings.project?.name ?? "0xpay"
export const adminEmail = rawSettings.api.user
export const adminPassword = rawSettings.api.password
export const sessionCookieName = process.env.DEV_SESSION_COOKIE_NAME || `${projectName}_e2e_sid`

export const pgConfig: PgConnectionConfig = {
  host: rawSettings.postgres.host,
  port: rawSettings.postgres.port,
  user: rawSettings.postgres.user,
  password: rawSettings.postgres.password,
}

export const redisConfig = {
  host: rawSettings.redis.host,
  port: rawSettings.redis.port,
  db: rawSettings.redis.db,
}

export const baseDbName = rawSettings.postgres.db
export const templateDbName = `${baseDbName}_e2e_test_template`

export function workerDbName(workerIndex: number): string {
  return `${baseDbName}_e2e_test_w${workerIndex}`
}

/** Boot-seeded tables preserved across per-test truncations (keeps the initial admin user). */
export const PRESERVE_TABLES = ["users"] as const
