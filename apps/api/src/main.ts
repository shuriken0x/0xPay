import { NestFactory } from "@nestjs/core"
import type { NestExpressApplication } from "@nestjs/platform-express"
import { Env } from "@share/env"
import ms from "ms"
import type { Server } from "node:http"
import "reflect-metadata"
import { Agent, setGlobalDispatcher } from "undici"
import { z } from "zod"
import { AppBootstrap } from "./app.bootstrap"
import { AppModule } from "./app.module"
import { AppLogger } from "./common/logging"
import { captureApiException, flushApiSentry, initApiSentry, isApiSentryEnabled } from "./common/sentry"
import { loadSettings } from "./config/settings.loader"
import { migrateDatabase } from "./db/migrate"

setGlobalDispatcher(
  new Agent({
    keepAliveTimeout: ms("10s"),
    keepAliveMaxTimeout: ms("30s"),
  }),
)

function resolveListenPort(): number {
  if (Env.isProduction()) {
    return Number(process.env.PORT ?? 8000)
  }
  const port = Number(process.env.API_PORT)
  if (!Number.isInteger(port) || port < 1) {
    throw new Error("API_PORT is not set. Start the API through `pnpm dev:stack` or `pnpm dev:api`.")
  }
  return port
}

async function bootstrap() {
  if (process.argv.includes("--migrate-only")) {
    initApiSentry(loadSettings())
    await migrateDatabase()
    return
  }

  initApiSentry(loadSettings())
  await migrateDatabase()
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
    rawBody: true,
    snapshot: !Env.isProduction(),
    bufferLogs: true,
    logger: new AppLogger({ colors: !Env.isProduction() }),
  })

  const server = app.getHttpServer() as Server
  server.keepAliveTimeout = ms("95s")
  server.headersTimeout = ms("96s")

  await AppBootstrap.upgrade(app)
  await app.listen(resolveListenPort(), "0.0.0.0")
}

void bootstrap()

process.on("unhandledRejection", (error) => {
  if (isApiSentryEnabled()) {
    captureApiException(error, { component: "unhandledRejection" })
    void flushApiSentry(2000).finally(() => process.exit(1))
    return
  }
  throw error
})

process.setMaxListeners(25)

z.config(z.locales.en())

// @ts-expect-error BigInt JSON serialization is intentionally installed once for API responses.
BigInt.prototype.toJSON = function () {
  return this.toString()
}
