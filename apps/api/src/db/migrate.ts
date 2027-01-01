import { migrate } from "drizzle-orm/node-postgres/migrator"
import { createDatabase } from "./client"

/** Applies committed Drizzle migrations before the application starts serving traffic. */
export async function migrateDatabase() {
  const { database, pool } = createDatabase({ max: 1 })
  try {
    await migrate(database, { migrationsFolder: "./src/db/migrations/drizzle" })
  } finally {
    await pool.end()
  }
}
