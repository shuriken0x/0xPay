import { Logger, OnApplicationShutdown } from "@nestjs/common"
import { Env } from "@share/env"
import { ErrorService } from "@share/errors"
import pg from "pg"
import type { databaseConfig } from "../config"

// The session store only runs short queries
const SESSION_POOL_MAX = 5

/**
 * Connections of the express-session store. A pool of its own, separate from the Drizzle and pg-boss pools,
 * so the three together count against the PostgreSQL `max_connections`.
 */
export class SessionPool extends pg.Pool implements OnApplicationShutdown {
  protected readonly logger = new Logger(SessionPool.name)

  constructor({ host, port, database, username, password }: ReturnType<typeof databaseConfig>) {
    const max = Env.isTest() ? Number(process.env.TEST_SESSION_POOL_MAX ?? 1) : SESSION_POOL_MAX
    super({ host, port, database, user: username, password, max })

    // An idle client that fails (for example a database restart) emits "error" on the pool.
    // Without a listener the event throws and crashes the process
    this.on("error", (error) => {
      this.logger.error({
        message: "Session pool error",
        error: ErrorService.serialize(error, { stack: true }),
      })
    })
  }

  // Not onModuleDestroy: that hook runs before connections close, while requests still read their sessions
  async onApplicationShutdown() {
    await this.end()
  }
}
