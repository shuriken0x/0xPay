import pg from "pg"
import { ConfigService } from "../../src/config/config.service"

export type TestDatabaseOptions = {
  /** Explicit database name. It must contain the `_test` marker. */
  database?: string
  /** Stable suffix for a parallel worker, such as `1` or `worker-a`. */
  workerId?: string | number
}

/**
 * Gets the database name for a test worker. TEST_DATABASE_NAME takes
 * precedence so CI can assign a database explicitly. Otherwise Vitest's
 * worker id is appended to the configured `<db>_test` name.
 */
export function getTestDatabaseName(options: TestDatabaseOptions = {}) {
  const configured = ConfigService.getConfig().postgres.db
  if (options.database) {
    assertTestDatabase(options.database)
    return options.database
  }
  if (options.workerId !== undefined) {
    return ConfigService.testDatabaseName(configured, options.workerId)
  }
  if (process.env.TEST_DATABASE_NAME) {
    assertTestDatabase(process.env.TEST_DATABASE_NAME)
    return process.env.TEST_DATABASE_NAME
  }

  const workerId = process.env.VITEST_POOL_ID ?? process.env.VITEST_WORKER_ID
  return ConfigService.testDatabaseName(configured, workerId)
}

export function assertTestDatabase(database: string) {
  if (!ConfigService.isTestDatabase(database)) {
    throw new Error(`Refusing to use "${database}": not a test database (test databases must contain the _test suffix)`)
  }
}

function quoteIdentifier(identifier: string) {
  return `"${identifier.replaceAll('"', '""')}"`
}

function maintenanceClient() {
  const { host, port, user, password } = ConfigService.getConfig().postgres
  return new pg.Client({ host, port, user, password, database: "postgres" })
}

/** Creates a test database on the configured PostgreSQL instance if needed. */
export async function ensureTestDatabase(database = getTestDatabaseName()) {
  assertTestDatabase(database)

  const client = maintenanceClient()
  await client.connect()
  try {
    const { rowCount } = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [database])
    if (!rowCount) {
      try {
        await client.query(`CREATE DATABASE ${quoteIdentifier(database)}`)
      } catch (error) {
        // Two Vitest workers may create their database at the same time.
        if ((error as { code?: string }).code !== "42P04") {
          throw error
        }
      }
    }
  } finally {
    await client.end()
  }

  return database
}

/** Drops and recreates a test database. Development and production databases are rejected. */
export async function recreateTestDatabase(database = getTestDatabaseName()) {
  assertTestDatabase(database)

  const client = maintenanceClient()
  await client.connect()
  try {
    await client.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
      [database],
    )
    await client.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(database)}`)
    await client.query(`CREATE DATABASE ${quoteIdentifier(database)}`)
  } finally {
    await client.end()
  }

  return database
}

/** Drops a test database after a run. Development and production databases are rejected. */
export async function dropTestDatabase(database = getTestDatabaseName()) {
  assertTestDatabase(database)

  const client = maintenanceClient()
  await client.connect()
  try {
    await client.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
      [database],
    )
    await client.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(database)}`)
  } finally {
    await client.end()
  }
}
