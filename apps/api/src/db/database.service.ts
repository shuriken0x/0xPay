import { Inject, Injectable, OnModuleDestroy } from "@nestjs/common"
import * as schema from "@share/db/schema"
import { Env } from "@share/env"
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres"
import pg from "pg"
import { settingsConfig } from "../config/settings.config"
import type { Settings } from "../config/settings.loader"

export type AppDatabase = NodePgDatabase<typeof schema>

@Injectable()
export class DatabaseService implements OnModuleDestroy {
  readonly db: AppDatabase
  private readonly pool: pg.Pool

  constructor(@Inject(settingsConfig.KEY) settings: Settings) {
    const { host, port, user, password, db } = settings.postgres
    const max = Env.isTest() ? Number(process.env.TEST_DB_POOL_MAX ?? 2) : 15
    this.pool = new pg.Pool({ host, port, user, password, database: db, max })
    this.db = drizzle(this.pool, { schema })
  }

  async onModuleDestroy() {
    await this.pool.end()
  }
}
