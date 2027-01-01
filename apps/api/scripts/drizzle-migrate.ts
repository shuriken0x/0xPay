import { drizzle } from "drizzle-orm/node-postgres"
import { migrate } from "drizzle-orm/node-postgres/migrator"
import pg from "pg"
import { ConfigService } from "../src/config/config.service"

const { host, port, user, password, db } = ConfigService.getConfig().postgres
const pool = new pg.Pool({ host, port, user, password, database: db, max: 1 })

try {
  await migrate(drizzle(pool), { migrationsFolder: "./src/db/migrations/drizzle" })
} finally {
  await pool.end()
}
