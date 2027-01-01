import KeyvValkey from "@keyv/valkey"
import { RedisModule, RedisService } from "@liaoliaots/nestjs-redis"
import { MQModule } from "@mq"
import { ThrottlerStorageRedisService } from "@nest-lab/throttler-storage-redis"
import { CacheModule } from "@nestjs/cache-manager"
import { type MiddlewareConsumer, Module, type NestModule } from "@nestjs/common"
import { ConfigModule } from "@nestjs/config"
import { ScheduleModule } from "@nestjs/schedule"
import { ThrottlerModule, ThrottlerModuleOptions } from "@nestjs/throttler"
import { Role } from "@share/entities"
import { Env } from "@share/env"
import ms from "ms"
import { AppBootstrap } from "./app.bootstrap"
import { I18nModule } from "./common/i18n"
import { PresenceModule } from "./common/presence"
import { WsRateLimitModule } from "./common/rate-limit"
import { captureApiException } from "./common/sentry"
import { databaseConfig, redisDsn } from "./config"
import { settingsConfig } from "./config/settings.config"
import type { Settings } from "./config/settings.loader"
import { loadSettings } from "./config/settings.loader"
import { DatabaseModule } from "./db/database.module"
import { SessionPool } from "./db/session-pool"
import { HealthController } from "./health/health.controller"
import { HealthService } from "./health/health.service"
import { AdminModule } from "./modules/admin/admin.module"
import { AuthMiddleware, AuthModule } from "./modules/auth"
import { ChainsModule } from "./modules/chains/chains.module"
import { ChargesModule } from "./modules/charges/charges.module"
import { CurrencyConverterModule } from "./modules/currency-converter/currency-converter.module"
import { DepositsModule } from "./modules/deposits"
import { InvoicesModule } from "./modules/invoices/invoices.module"
import { LedgerModule } from "./modules/ledger"
import { ProjectsModule } from "./modules/projects"
import { TreasuryModule } from "./modules/treasury"
import { WebhooksModule } from "./modules/webhooks"

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, cache: true, load: [settingsConfig] }),
    CacheModule.registerAsync({
      isGlobal: true,
      inject: [settingsConfig.KEY],
      useFactory: async (settings: Settings) => {
        const keyPrefix =
          Env.isTest() && process.env.TEST_REDIS_KEY_PREFIX ? `${process.env.TEST_REDIS_KEY_PREFIX}:` : undefined
        return {
          stores: [new KeyvValkey(redisDsn(settings), keyPrefix ? { keyPrefix } : {})],
        }
      },
    }),
    DatabaseModule,
    RedisModule.forRoot({
      config: [
        {
          namespace: "default",
          url: redisDsn(loadSettings()),
          ...(Env.isTest() && process.env.TEST_REDIS_KEY_PREFIX
            ? { keyPrefix: `${process.env.TEST_REDIS_KEY_PREFIX}:` }
            : {}),
        },
      ],
      closeClient: true,
      readyLog: true,
      errorLog: true,
      commonOptions: {
        family: 4,
        enableReadyCheck: true,
        connectTimeout: 10000,
        keepAlive: 10000,
        retryStrategy(times) {
          if (times > 20) {
            return null
          }
          return Math.min(times * 100, 3000)
        },
        reconnectOnError(err) {
          return err.message.includes("READONLY")
        },
        maxRetriesPerRequest: 3,
        enableOfflineQueue: true,
        enableAutoPipelining: true,
      },
    }),
    ThrottlerModule.forRootAsync({
      inject: [RedisService],
      useFactory: (redisService: RedisService) => {
        return {
          throttlers: [
            {
              name: "default",
              ttl: ms("1m"),
              limit: 50,
            },
          ],
          storage: new ThrottlerStorageRedisService(redisService.getOrThrow()),
        } as ThrottlerModuleOptions
      },
    }),
    MQModule.forRoot({
      connection: databaseConfig(loadSettings()),
      options: {
        schema: "pgboss",
        useListenNotify: true,
        supervise: true,
        max: Env.isTest() ? Number(process.env.TEST_MQ_POOL_MAX ?? 1) : 5,

        persistWarnings: true,
        warningRetentionDays: 30,
        warningSlowQuerySeconds: ms("10s") / 1000,
        warningQueueSize: 250,
      },
      declare: AppBootstrap.declareQueues,
      onError: (error, context) => {
        captureApiException(error, {
          component: "mq",
          queue: context.queue,
          extras: { source: context.source, jobIds: context.jobIds },
        })
      },
    }),
    ...(Env.isProduction() ? [ScheduleModule.forRoot()] : []),
    I18nModule,
    AuthModule,
    PresenceModule,
    ChainsModule,
    CurrencyConverterModule,
    ProjectsModule,
    WebhooksModule,
    LedgerModule,
    ChargesModule,
    InvoicesModule,
    DepositsModule,
    TreasuryModule,
    AdminModule,
    WsRateLimitModule.forRoot({
      limits: {
        [Role.Normal]: { points: 30, duration: 30 },
        [Role.Admin]: { points: 150, duration: 15 },
      },
    }),
  ],
  controllers: [HealthController],
  providers: [
    HealthService,
    {
      provide: SessionPool,
      inject: [settingsConfig.KEY],
      useFactory: (settings: Settings) => new SessionPool(databaseConfig(settings)),
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(AuthMiddleware).forRoutes("*")
  }
}
