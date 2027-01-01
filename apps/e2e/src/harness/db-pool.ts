import pg from "pg"

export interface PgConnectionConfig {
  host: string
  port: number
  user: string
  password: string
}

const TEST_DB_PATTERN = /_test(?:_|$)/

function quoteIdent(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`
}

/** Ensures that destructive DB operations only ever target a test database. */
export function assertTestDatabase(name: string): void {
  if (!TEST_DB_PATTERN.test(name)) {
    throw new Error(`Refusing to operate on non-test database "${name}". Name must contain "_test".`)
  }
}

async function withAdminClient<T>(config: PgConnectionConfig, fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: "postgres",
  })
  await client.connect()
  try {
    return await fn(client)
  } finally {
    await client.end()
  }
}

/** Terminates all active PostgreSQL sessions connected to `dbName`. */
export async function terminateConnections(client: pg.Client, dbName: string): Promise<void> {
  assertTestDatabase(dbName)
  await client.query(
    `
      SELECT pg_terminate_backend(pid)
      FROM pg_stat_activity
      WHERE datname = $1
        AND pid <> pg_backend_pid()
    `,
    [dbName],
  )
}

/** Recreates `templateDb`, runs migrations against it, and closes any lingering connections. */
export async function ensureTemplateDatabase(
  pgConfig: PgConnectionConfig,
  templateDb: string,
  migrateFn: (dbName: string) => Promise<void>,
): Promise<void> {
  assertTestDatabase(templateDb)
  await withAdminClient(pgConfig, async (client) => {
    await terminateConnections(client, templateDb)
    await client.query(`DROP DATABASE IF EXISTS ${quoteIdent(templateDb)}`)
    await client.query(`CREATE DATABASE ${quoteIdent(templateDb)}`)
  })

  await migrateFn(templateDb)

  await withAdminClient(pgConfig, async (client) => {
    await terminateConnections(client, templateDb)
  })
}

/** Clones `targetDb` from `templateDb`, replacing `targetDb` if it already exists. */
export async function cloneDatabaseFromTemplate(
  pgConfig: PgConnectionConfig,
  targetDb: string,
  templateDb: string,
): Promise<void> {
  assertTestDatabase(targetDb)
  assertTestDatabase(templateDb)
  await withAdminClient(pgConfig, async (client) => {
    await client.query(`SELECT pg_advisory_lock(hashtext($1))`, [templateDb])
    try {
      await terminateConnections(client, templateDb)
      await terminateConnections(client, targetDb)
      await client.query(`DROP DATABASE IF EXISTS ${quoteIdent(targetDb)}`)
      await client.query(`CREATE DATABASE ${quoteIdent(targetDb)} TEMPLATE ${quoteIdent(templateDb)}`)
    } finally {
      await client.query(`SELECT pg_advisory_unlock(hashtext($1))`, [templateDb]).catch(() => undefined)
    }
  })
}

/** Truncates all public tables in `dbName` except those listed in `preserveTables`. */
export async function truncatePublicTables(
  pgConfig: PgConnectionConfig,
  dbName: string,
  preserveTables: readonly string[] = [],
): Promise<void> {
  assertTestDatabase(dbName)
  const preserveSet = new Set(preserveTables)
  const client = new pg.Client({
    host: pgConfig.host,
    port: pgConfig.port,
    user: pgConfig.user,
    password: pgConfig.password,
    database: dbName,
  })
  await client.connect()
  try {
    const result = await client.query<{ tablename: string }>(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`,
    )
    const tablesToTruncate = result.rows.map((row) => row.tablename).filter((name) => !preserveSet.has(name))
    if (tablesToTruncate.length === 0) return
    const list = tablesToTruncate.map(quoteIdent).join(", ")
    await client.query(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`)
  } finally {
    await client.end()
  }
}

/** Drops a test database if it exists after terminating active connections. */
export async function dropDatabase(pgConfig: PgConnectionConfig, dbName: string): Promise<void> {
  assertTestDatabase(dbName)
  await withAdminClient(pgConfig, async (client) => {
    await terminateConnections(client, dbName)
    await client.query(`DROP DATABASE IF EXISTS ${quoteIdent(dbName)}`)
  })
}
