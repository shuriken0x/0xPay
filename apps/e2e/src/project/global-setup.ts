import { drizzle } from "drizzle-orm/node-postgres"
import { migrate } from "drizzle-orm/node-postgres/migrator"
import Redis from "ioredis"
import fs from "node:fs"
import path from "node:path"
import pg from "pg"
import { ensureTemplateDatabase } from "../harness"
import { apiDir, migrationsFolder, pgConfig, redisConfig, templateDbName, webDir } from "./config"

async function assertPostgresReachable(): Promise<void> {
  const client = new pg.Client({
    host: pgConfig.host,
    port: pgConfig.port,
    user: pgConfig.user,
    password: pgConfig.password,
    database: "postgres",
    connectionTimeoutMillis: 3_000,
  })
  try {
    await client.connect()
    await client.query("SELECT 1")
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    throw new Error(
      `PostgreSQL is not reachable at ${pgConfig.host}:${pgConfig.port} (${message}). Start local infrastructure with: pnpm dev:stack:infra`,
    )
  } finally {
    await client.end().catch(() => undefined)
  }
}

async function assertRedisReachable(): Promise<void> {
  const client = new Redis({
    host: redisConfig.host,
    port: redisConfig.port,
    lazyConnect: true,
    connectTimeout: 3_000,
    maxRetriesPerRequest: 1,
  })
  try {
    await client.connect()
    await client.ping()
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    throw new Error(
      `Redis is not reachable at ${redisConfig.host}:${redisConfig.port} (${message}). Start local infrastructure with: pnpm dev:stack:infra`,
    )
  } finally {
    client.disconnect()
  }
}

function assertBuildArtifactsExist(): void {
  const apiEntry = path.join(apiDir, "dist/main.js")
  const webBuildId = path.join(webDir, ".next/BUILD_ID")

  if (!fs.existsSync(apiEntry)) {
    throw new Error(`API build artifact missing at ${apiEntry}. Run: pnpm build`)
  }
  if (!fs.existsSync(webBuildId)) {
    throw new Error(`Web build artifact missing at ${webBuildId}. Run: pnpm build`)
  }
}

async function runDrizzleMigrations(dbName: string): Promise<void> {
  const pool = new pg.Pool({
    host: pgConfig.host,
    port: pgConfig.port,
    user: pgConfig.user,
    password: pgConfig.password,
    database: dbName,
  })
  try {
    const db = drizzle(pool)
    await migrate(db, { migrationsFolder })
  } finally {
    await pool.end()
  }
}

export default async function globalSetup(): Promise<void> {
  if (process.env.E2E_ATTACH_URL?.trim()) {
    return
  }

  await assertPostgresReachable()
  await assertRedisReachable()
  assertBuildArtifactsExist()

  await ensureTemplateDatabase(pgConfig, templateDbName, runDrizzleMigrations)
}
