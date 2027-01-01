import { drizzle } from "drizzle-orm/node-postgres"
import { migrate } from "drizzle-orm/node-postgres/migrator"
import pg from "pg"
import { ConfigService } from "../src/config/config.service"

if (process.env.NODE_ENV !== "development") {
  throw new Error(`Refusing to reset database when NODE_ENV="${process.env.NODE_ENV}". Expected "development".`)
}

const { host, port, user, password, db } = ConfigService.getConfig().postgres

if (db.includes("_test")) {
  throw new Error(`Refusing to reset test database "${db}". Use test:db:recreate for test databases.`)
}

const pool = new pg.Pool({ host, port, user, password, database: db, max: 1 })

try {
  await pool.query(`
    DROP SCHEMA IF EXISTS drizzle CASCADE;
    DROP SCHEMA IF EXISTS public CASCADE;
    CREATE SCHEMA public;
  `)
  await migrate(drizzle(pool), { migrationsFolder: "./src/db/migrations/drizzle" })
  console.log(`Reset and migrated development database "${db}".`)
} finally {
  await pool.end()
}
