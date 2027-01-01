import { migrate } from "drizzle-orm/node-postgres/migrator"
import pg from "pg"
import { ConfigService } from "../../src/config/config.service"
import { createDatabase } from "../../src/db/client"
import { assertTestDatabase, ensureTestDatabase, getTestDatabaseName } from "./test-database"

export {
  assertTestDatabase,
  dropTestDatabase,
  ensureTestDatabase,
  getTestDatabaseName,
  recreateTestDatabase,
} from "./test-database"

export type TestDataSource = {
  database: string
  query: (text: string, values?: unknown[]) => Promise<any[]>
  destroy: () => Promise<void>
}

type TestDataSourceOverrides = { database?: string; workerId?: string | number }

/** Test database connection backed by pg. The schema is created by Drizzle migrations. */
export async function createTestDataSource(overrides: TestDataSourceOverrides = {}): Promise<TestDataSource> {
  const database = getTestDatabaseName({ database: overrides.database, workerId: overrides.workerId })
  assertTestDatabase(database)
  await ensureTestDatabase(database)

  const pool = new pg.Pool({ ...ConfigService.getConfig().postgres, database, max: 3 })
  const query = async (text: string, values?: unknown[]) => (await pool.query(text, values)).rows
  const { database: drizzleDatabase } = createDatabase({ database, max: 2 })
  try {
    await migrate(drizzleDatabase, { migrationsFolder: "./src/db/migrations/drizzle" })
  } finally {
    await drizzleDatabase.$client.end()
  }

  return { database, query, destroy: () => pool.end() }
}

export async function createWorkerTestDataSource(workerId: string | number, overrides: TestDataSourceOverrides = {}) {
  return createTestDataSource({ ...overrides, workerId })
}

/** Empties every application table in the public schema. Call in beforeEach when reusing a test DB. */
export async function truncateAll(dataSource: TestDataSource) {
  const [{ db }]: { db: string }[] = await dataSource.query(`SELECT current_database() AS db`)
  if (!ConfigService.isTestDatabase(db)) {
    throw new Error(`Refusing to truncate "${db}": not a test database`)
  }

  const rows: { tablename: string }[] = await dataSource.query(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename NOT LIKE '__drizzle%'`,
  )
  if (rows.length === 0) {
    return
  }
  const tables = rows.map((row) => `"public"."${row.tablename.replaceAll('"', '""')}"`)
  await dataSource.query(`TRUNCATE ${tables.join(", ")} RESTART IDENTITY CASCADE`)

  // Also clear stale pg-boss jobs so previous test runs never leak into subsequent runs.
  const pgbossTables: { tablename: string }[] = await dataSource.query(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'pgboss' AND tablename = 'job'`,
  )
  if (pgbossTables.length > 0) {
    await dataSource.query(`DELETE FROM "pgboss"."job"`)
  }
}
