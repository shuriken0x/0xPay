import * as schema from "@share/db/schema"
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres"
import pg from "pg"
import { createE2eTest } from "../harness"
import {
  PRESERVE_TABLES,
  adminEmail,
  adminPassword,
  apiDir,
  pgConfig,
  redisConfig,
  sessionCookieName,
  templateDbName,
  webDir,
  workerDbName,
} from "./config"

export type E2eDb = NodePgDatabase<typeof schema>

const baseTest = createE2eTest({
  pgConfig,
  redisConfig,
  templateDbName,
  workerDbName,
  sessionCookieName,
  preserveTables: PRESERVE_TABLES,
  buildApiService: (env, apiPort) => ({
    name: `api-w${env.workerIndex}`,
    command: process.execPath,
    args: ["dist/main.js"],
    cwd: apiDir,
    env: {
      ...process.env,
      NODE_ENV: "test",
      API_PORT: String(apiPort),
      DEV_PROXY_URL: env.baseURL,
      DEV_SESSION_COOKIE_NAME: env.sessionCookieName,
      TEST_DATABASE_NAME: env.dbName,
      TEST_REDIS_KEY_PREFIX: env.redisKeyPrefix,
      TEST_MEDIA_ROOT: env.mediaDir,
    },
    healthUrl: `http://127.0.0.1:${apiPort}/health`,
    isHealthyStatus: (status) => status === 200,
    startupTimeoutMs: 30_000,
  }),
  buildWebService: (env, apiPort, webPort) => ({
    name: `web-w${env.workerIndex}`,
    command: "pnpm",
    args: ["exec", "next", "start", "--hostname", "127.0.0.1", "--port", String(webPort)],
    cwd: webDir,
    env: {
      ...process.env,
      NODE_ENV: "production",
      WEB_PORT: String(webPort),
      API_INTERNAL_URL: `http://127.0.0.1:${apiPort}`,
      DEV_PROXY_URL: env.baseURL,
      DEV_SESSION_COOKIE_NAME: env.sessionCookieName,
    },
    healthUrl: `http://127.0.0.1:${webPort}/`,
    isHealthyStatus: (status) => status >= 200 && status < 500,
    startupTimeoutMs: 30_000,
  }),
})

export interface ProjectTestFixtures {
  adminCredentials: { email: string; password: string }
}

export interface ProjectWorkerFixtures {
  db: E2eDb
}

export const test = baseTest.extend<ProjectTestFixtures, ProjectWorkerFixtures>({
  // eslint-disable-next-line no-empty-pattern
  adminCredentials: async ({}, use) => {
    await use({ email: adminEmail, password: adminPassword })
  },

  db: [
    async ({ workerEnv }, use) => {
      const pool = new pg.Pool({
        host: pgConfig.host,
        port: pgConfig.port,
        user: pgConfig.user,
        password: pgConfig.password,
        database: workerEnv.dbName,
        max: 1,
      })
      const db = drizzle(pool, { schema })
      try {
        await use(db)
      } finally {
        await pool.end()
      }
    },
    { scope: "worker" },
  ],
})

export { expect } from "@playwright/test"
