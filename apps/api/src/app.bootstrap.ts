import type { MQ } from "@mq"
import { Logger } from "@nestjs/common"
import { ConfigService as NestConfigService } from "@nestjs/config"
import type { NestExpressApplication } from "@nestjs/platform-express"
import { getSessionCookieName } from "@share"
import { Env } from "@share/env"
import { ErrorService } from "@share/errors"
import pgSession from "connect-pg-simple"
import cookieParser from "cookie-parser"
import type { Request } from "express"
import { json, urlencoded } from "express"
import session from "express-session"
import fs from "fs"
import ms from "ms"
import { APIExceptionFilter, ProblemDetailsMapper } from "./common/api"
import { NullJsonInterceptor, OkStatusInterceptor, RequestIdMiddleware } from "./common/http"
import { I18nService, LocaleMiddleware } from "./common/i18n"
import { RedisIoAdapter } from "./common/redis-io.adapter"
import { ValidationPipe } from "./common/validation"
import { ConfigService } from "./config"
import { sessionConfig } from "./config/config"
import type { Settings } from "./config/settings.loader"
import { SessionPool } from "./db/session-pool"
import { declareDepositQueues } from "./modules/deposits"
import { declareInvoiceQueues } from "./modules/invoices/invoice.queues"
import { declareTreasuryQueues } from "./modules/treasury"
import { declareWebhookQueues } from "./modules/webhooks"

const keepRawBody = (req: Request & { rawBody?: Buffer }, _res: unknown, buffer: Buffer) => {
  if (Buffer.isBuffer(buffer)) {
    req.rawBody = buffer
  }
}

/**
 * Wires the Express layer and the global HTTP pipeline. The order of the calls in `upgrade` is the middleware order.
 */
export class AppBootstrap {
  public static async upgrade(app: NestExpressApplication) {
    const settings = app.get(NestConfigService).getOrThrow<Settings>("settings")
    const sessionSettings = sessionConfig(settings)
    fs.mkdirSync(ConfigService.mediaPrivateRoot, { recursive: true })

    app.disable("x-powered-by")
    app.set("trust proxy", 1)
    app.set("query parser", "extended")

    // First, so that a request rejected by a body parser still has a traceId
    const requestIdMiddleware = new RequestIdMiddleware()
    app.use(requestIdMiddleware.use.bind(requestIdMiddleware))

    app.use(json({ limit: "10mb", verify: keepRawBody }))
    app.use(urlencoded({ limit: "10mb", extended: true, verify: keepRawBody }))

    // /health stays without the prefix: it is called by the devops healthcheck
    app.setGlobalPrefix("api", { exclude: ["health"] })

    const redisIoAdapter = new RedisIoAdapter(app)
    await redisIoAdapter.connectToRedis()
    app.useWebSocketAdapter(redisIoAdapter)

    const PGStorage = pgSession(session)
    const storageLogger = new Logger("SessionStorage")

    app.use(cookieParser())
    const localeMiddleware = new LocaleMiddleware()
    app.use(localeMiddleware.use.bind(localeMiddleware))
    app.use(
      session({
        proxy: true,
        name: getSessionCookieName(),
        secret: sessionSettings.secret,
        resave: false,
        saveUninitialized: false,
        rolling: true,
        store: new PGStorage({
          pool: app.get(SessionPool),
          schemaName: "public",
          tableName: "session",
          createTableIfMissing: false,
          ttl: sessionSettings.maxAge / 1000,
          pruneSessionInterval: ms("1h") / 1000,
          errorLog: (error) => {
            storageLogger.error({
              message: "Session store error",
              error: ErrorService.serialize(error),
            })
          },
          disableTouch: false,
        }),
        cookie: {
          httpOnly: true,
          sameSite: "lax",
          secure: Env.isProduction(),
          priority: "high",
          maxAge: sessionSettings.maxAge,
        },
      }),
    )

    app.useGlobalInterceptors(new OkStatusInterceptor())
    app.useGlobalFilters(new APIExceptionFilter(new ProblemDetailsMapper(), app.get(I18nService)))
    app.useGlobalPipes(new ValidationPipe())
    app.useGlobalInterceptors(new NullJsonInterceptor())

    app.enableShutdownHooks()
  }

  /**
   * The single place where pg-boss queues are declared at startup,
   * before any service calls mq.work() or mq.send().
   */
  public static async declareQueues(mq: MQ) {
    await declareWebhookQueues(mq)
    await declareInvoiceQueues(mq)
    await declareDepositQueues(mq)
    await declareTreasuryQueues(mq)
  }
}
