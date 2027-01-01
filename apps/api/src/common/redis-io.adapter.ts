import { RedisService } from "@liaoliaots/nestjs-redis"
import { INestApplication, Logger } from "@nestjs/common"
import { IoAdapter } from "@nestjs/platform-socket.io"
import { Env } from "@share/env"
import { createAdapter } from "@socket.io/redis-adapter"
import { Redis } from "ioredis"
import ms from "ms"
import { Server, ServerOptions, Socket } from "socket.io"

type WsAuthMiddleware = (socket: Socket, next: (err?: Error) => void) => void | Promise<void>

export class RedisIoAdapter extends IoAdapter {
  protected readonly logger = new Logger(RedisIoAdapter.name)
  private adapterConstructor?: ReturnType<typeof createAdapter>
  private pubClient?: Redis
  private subClient?: Redis
  private readonly redis: Redis
  private readonly wsAuthMiddleware?: WsAuthMiddleware

  constructor(
    protected app: INestApplication,
    wsAuthMiddleware?: WsAuthMiddleware,
  ) {
    super(app)
    this.redis = app.get(RedisService).getOrThrow()
    this.wsAuthMiddleware = wsAuthMiddleware
  }

  async connectToRedis(timeoutMs = ms("10s")) {
    if (this.adapterConstructor) return

    const pubClient = this.redis.duplicate({ enableAutoPipelining: false, lazyConnect: false })
    const subClient = pubClient.duplicate()
    pubClient.on("error", (error) => this.logger.error(`Redis Socket.IO publisher error: ${error.message}`))
    subClient.on("error", (error) => this.logger.error(`Redis Socket.IO subscriber error: ${error.message}`))

    const results = await Promise.allSettled([
      this.waitForReady(pubClient, "publisher", timeoutMs),
      this.waitForReady(subClient, "subscriber", timeoutMs),
    ])
    const failed = results.find((result): result is PromiseRejectedResult => result.status === "rejected")
    if (failed) {
      pubClient.disconnect()
      subClient.disconnect()
      throw failed.reason
    }

    this.pubClient = pubClient
    this.subClient = subClient
    const keyPrefix = Env.isTest() ? process.env.TEST_REDIS_KEY_PREFIX : undefined
    this.adapterConstructor = keyPrefix
      ? createAdapter(pubClient, subClient, { key: keyPrefix })
      : createAdapter(pubClient, subClient)
  }

  createIOServer(port: number, options?: ServerOptions) {
    if (!this.adapterConstructor) {
      throw new Error("RedisIoAdapter: connectToRedis() must complete before the app starts listening")
    }

    const server = super.createIOServer(port, options) as Server
    server.adapter(this.adapterConstructor)

    if (this.wsAuthMiddleware) {
      const middleware = this.wsAuthMiddleware
      // eslint-disable-next-line @typescript-eslint/no-misused-promises
      server.use(middleware)
      server.on("new_namespace", (namespace) => {
        // eslint-disable-next-line @typescript-eslint/no-misused-promises
        namespace.use(middleware)
      })
    }

    return server
  }

  async dispose() {
    await super.dispose()
    await this.closeRedisConnections()
  }

  private async closeRedisConnections() {
    const clients = [this.pubClient, this.subClient].filter((client): client is Redis => !!client)
    await Promise.allSettled(
      clients.map((client) => (client.status === "ready" ? client.quit() : Promise.resolve(client.disconnect()))),
    )
    clients.forEach((client) => client.disconnect())
  }

  private waitForReady(client: Redis, name: string, timeoutMs: number) {
    if (client.status === "ready") return Promise.resolve()

    return new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer)
        client.off("ready", onReady)
        client.off("end", onEnd)
      }
      const onReady = () => {
        cleanup()
        resolve()
      }
      const onEnd = () => {
        cleanup()
        reject(new Error(`Redis Socket.IO ${name} connection ended before becoming ready`))
      }
      const timer = setTimeout(() => {
        cleanup()
        reject(new Error(`Redis Socket.IO ${name} was not ready within ${timeoutMs}ms`))
      }, timeoutMs)

      client.once("ready", onReady)
      client.once("end", onEnd)
    })
  }
}
