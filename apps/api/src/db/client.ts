import * as schema from "@share/db/schema"
import { Env } from "@share/env"
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres"
import pg from "pg"
import { loadSettings } from "../config/settings.loader"

export type AppDatabase = NodePgDatabase<typeof schema>

export function createDatabase(options: { database?: string; max?: number } = {}) {
  const { host, port, user, password, db } = loadSettings().postgres
  const defaultMax = Env.isTest() ? Number(process.env.TEST_DB_POOL_MAX ?? 2) : 15
  const pool = new pg.Pool({
    host,
    port,
    user,
    password,
    database: options.database ?? db,
    max: options.max ?? defaultMax,
  })
  const database = drizzle(pool, { schema })

  return { database, pool }
}
