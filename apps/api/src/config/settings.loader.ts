import { Blockchain, sentrySettingsSchema } from "@share"
import { Env } from "@share/env"
import appRoot from "app-root-path"
import fs from "fs"
import yaml from "js-yaml"
import path from "path"
import { z } from "zod"

const networkConfigSchema = z.object({
  enabled: z.boolean().default(false),
  rpcUrl: z.string().min(1).optional(),
  wsUrl: z.string().min(1).optional(),
})

export const settingsSchema = z.object({
  postgres: z.object({
    host: z.string(),
    port: z.number().int(),
    user: z.string(),
    password: z.string(),
    db: z.string(),
  }),
  redis: z.object({ host: z.string(), port: z.number().int(), db: z.number().int() }),
  sentry: sentrySettingsSchema.optional(),
  networks: z.partialRecord(z.enum(Blockchain), networkConfigSchema).default({}),
  api: z.object({
    user: z.string(),
    password: z.string(),
    sessionSecret: z.string().length(64),
    masterSeed: z.string().regex(/^[0-9a-f]{64}$/i, "masterSeed must be a 64-character hex string"),
    jwtPrivateKey: z.string(),
  }),
})

export type Settings = z.infer<typeof settingsSchema>

export function testDatabaseName(db: string, workerId?: string | number) {
  const base = `${db.replace(/_test(?:_.*)?$/, "")}_test`
  if (workerId === undefined || String(workerId).length === 0) return base
  return `${base}_${String(workerId).replace(/[^a-zA-Z0-9_]/g, "_")}`
}

export function isTestDatabase(db: string) {
  return /_test(?:_|$)/.test(db)
}

/** Reads and validates the settings file used by the current process. */
export function loadSettings(): Settings {
  const isDev = Env.isDevelopment() || Env.isTest()
  // DEV_SETTINGS_FILE lets a second development stack use its own settings file (never in production)
  const override = isDev ? process.env.DEV_SETTINGS_FILE : undefined
  const settingsPath = override
    ? path.resolve(override)
    : path.join(appRoot.path, isDev ? "dev-settings.yaml" : "settings.yaml")
  const settings = settingsSchema.parse(yaml.load(fs.readFileSync(settingsPath, "utf-8")))
  if (Env.isTest()) {
    settings.postgres.db = process.env.TEST_DATABASE_NAME ?? testDatabaseName(settings.postgres.db)
    if (process.env.TEST_REDIS_DB !== undefined && process.env.TEST_REDIS_DB.length > 0) {
      const redisDb = Number(process.env.TEST_REDIS_DB)
      if (!Number.isInteger(redisDb) || redisDb < 0) {
        throw new Error(`Invalid TEST_REDIS_DB value "${process.env.TEST_REDIS_DB}": expected a non-negative integer`)
      }
      settings.redis.db = redisDb
    }
  }
  return settings
}
