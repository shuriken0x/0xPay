import { test as base } from "@playwright/test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { cloneDatabaseFromTemplate, dropDatabase, truncatePublicTables, type PgConnectionConfig } from "./db-pool"
import { allocatePorts } from "./ports"
import { ProcessManager, type ManagedServiceSpec } from "./process-manager"
import { startE2eProxy } from "./proxy-server"
import { deleteRedisKeysByPrefix } from "./redis-pool"

export interface E2eWorkerEnv {
  workerIndex: number
  baseURL: string
  apiUrl: string
  webUrl: string
  dbName: string
  redisDb: number
  redisKeyPrefix: string
  mediaDir: string
  sessionCookieName: string
}

export interface CreateE2eTestConfig {
  pgConfig: PgConnectionConfig
  redisConfig: { host: string; port: number; db?: number }
  templateDbName: string
  workerDbName: (workerIndex: number) => string
  sessionCookieName: string
  preserveTables: readonly string[]
  staticDir?: string
  apiPrefixes?: string[]
  wsPrefixes?: string[]
  buildApiService: (env: E2eWorkerEnv, apiPort: number) => ManagedServiceSpec
  buildWebService: (env: E2eWorkerEnv, apiPort: number, webPort: number) => ManagedServiceSpec
}

function cleanMediaContents(mediaDir: string): void {
  if (!fs.existsSync(mediaDir)) {
    fs.mkdirSync(path.join(mediaDir, "private"), { recursive: true })
    return
  }
  for (const entry of fs.readdirSync(mediaDir)) {
    const fullPath = path.join(mediaDir, entry)
    if (fs.statSync(fullPath).isDirectory()) {
      for (const sub of fs.readdirSync(fullPath)) {
        fs.rmSync(path.join(fullPath, sub), { recursive: true, force: true })
      }
    } else {
      fs.rmSync(fullPath, { recursive: true, force: true })
    }
  }
  fs.mkdirSync(path.join(mediaDir, "private"), { recursive: true })
}

/**
 * Creates a Playwright `test` instance with per-worker isolated DB, Redis DB,
 * media directory, spawned API/Web services, and a Node reverse proxy.
 */
export function createE2eTest(config: CreateE2eTestConfig) {
  return base.extend<{ resetState: void }, { workerEnv: E2eWorkerEnv }>({
    workerEnv: [
      // eslint-disable-next-line no-empty-pattern
      async ({}, use, workerInfo) => {
        const workerIndex = workerInfo.workerIndex
        const attachUrl = process.env.E2E_ATTACH_URL?.trim()
        const redisDb = config.redisConfig.db ?? 0
        const redisKeyPrefix = `e2e:w${workerIndex}`

        if (attachUrl) {
          const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), `e2e-media-attach-w${workerIndex}-`))
          fs.mkdirSync(path.join(mediaDir, "private"), { recursive: true })
          const env: E2eWorkerEnv = {
            workerIndex,
            baseURL: attachUrl.replace(/\/+$/, ""),
            apiUrl: attachUrl.replace(/\/+$/, ""),
            webUrl: attachUrl.replace(/\/+$/, ""),
            dbName: config.workerDbName(workerIndex),
            redisDb,
            redisKeyPrefix,
            mediaDir,
            sessionCookieName: config.sessionCookieName,
          }
          try {
            await use(env)
          } finally {
            fs.rmSync(mediaDir, { recursive: true, force: true })
          }
          return
        }

        const [proxyPort, apiPort, webPort] = await allocatePorts(3)
        const dbName = config.workerDbName(workerIndex)
        const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), `e2e-media-w${workerIndex}-`))
        fs.mkdirSync(path.join(mediaDir, "private"), { recursive: true })

        const workerEnv: E2eWorkerEnv = {
          workerIndex,
          baseURL: `http://127.0.0.1:${proxyPort}`,
          apiUrl: `http://127.0.0.1:${apiPort}`,
          webUrl: `http://127.0.0.1:${webPort}`,
          dbName,
          redisDb,
          redisKeyPrefix,
          mediaDir,
          sessionCookieName: config.sessionCookieName,
        }

        await cloneDatabaseFromTemplate(config.pgConfig, dbName, config.templateDbName)
        await deleteRedisKeysByPrefix({
          host: config.redisConfig.host,
          port: config.redisConfig.port,
          db: redisDb,
          prefix: redisKeyPrefix,
        })

        const processManager = new ProcessManager()
        let proxy: Awaited<ReturnType<typeof startE2eProxy>> | null = null

        try {
          await processManager.start(config.buildApiService(workerEnv, apiPort))
          await processManager.start(config.buildWebService(workerEnv, apiPort, webPort))

          const staticMounts: Array<{ prefix: string; dir: string }> = [{ prefix: "/media", dir: mediaDir }]
          if (config.staticDir) {
            staticMounts.push({ prefix: "/static", dir: config.staticDir })
          }

          proxy = await startE2eProxy({
            port: proxyPort,
            apiTarget: { host: "127.0.0.1", port: apiPort },
            webTarget: { host: "127.0.0.1", port: webPort },
            apiPrefixes: config.apiPrefixes,
            wsPrefixes: config.wsPrefixes,
            staticMounts,
          })

          await use(workerEnv)
        } finally {
          if (proxy) {
            await proxy.close().catch(() => undefined)
          }
          await processManager.stopAll().catch(() => undefined)
          fs.rmSync(mediaDir, { recursive: true, force: true })
          await deleteRedisKeysByPrefix({
            host: config.redisConfig.host,
            port: config.redisConfig.port,
            db: redisDb,
            prefix: redisKeyPrefix,
          }).catch(() => undefined)
          if (process.env.E2E_KEEP_DBS !== "1") {
            await dropDatabase(config.pgConfig, dbName).catch(() => undefined)
          }
        }
      },
      { scope: "worker" },
    ],

    baseURL: async ({ workerEnv }, use) => {
      await use(workerEnv.baseURL)
    },

    resetState: [
      async ({ workerEnv }, use) => {
        const attachUrl = process.env.E2E_ATTACH_URL?.trim()
        const shouldReset = !attachUrl || process.env.E2E_RESET_IN_ATTACH === "1"
        if (shouldReset) {
          await truncatePublicTables(config.pgConfig, workerEnv.dbName, config.preserveTables)
          await deleteRedisKeysByPrefix({
            host: config.redisConfig.host,
            port: config.redisConfig.port,
            db: workerEnv.redisDb,
            prefix: workerEnv.redisKeyPrefix,
          })
          cleanMediaContents(workerEnv.mediaDir)
        }
        await use()
      },
      { auto: true },
    ],
  })
}
