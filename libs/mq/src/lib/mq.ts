import { Injectable, Logger, OnModuleDestroy } from "@nestjs/common"
import { ErrorService } from "@share/errors"
import ms from "ms"
import { type ConstructorOptions, PgBoss } from "pg-boss"
import type { MQErrorHandler } from "./mq.interfaces"
import { MQModuleOptions } from "./mq.module"

@Injectable()
export class MQ extends PgBoss implements OnModuleDestroy {
  protected logger = new Logger(MQ.name)
  protected readonly onError?: MQErrorHandler

  protected constructor(options: ConstructorOptions, onError?: MQErrorHandler) {
    super(options)
    this.onError = onError

    // The listeners are attached here, not in onModuleInit: initialize() calls start() before Nest runs the
    // lifecycle hooks, and an "error" event without a listener throws
    this.on("warning", (warning) => {
      this.logger.warn(warning)
    })

    this.on("error", (e) => {
      this.logger.error({
        error: ErrorService.serialize(e, { stack: true }),
      })
      this.onError?.(e, { source: "boss" })
    })
  }

  async onModuleDestroy() {
    await this.stop({
      close: true,
      graceful: true,
      timeout: ms("5s"),
    })
  }

  public static async initialize({
    connection,
    declare,
    options,
    onError,
  }: {
    connection: MQModuleOptions["connection"]
    declare: MQModuleOptions["declare"]
    options: MQModuleOptions["options"]
    onError?: MQModuleOptions["onError"]
  }) {
    const { host, port, username, password, database } = connection
    // Percent-encoded: a raw "@", ":", "/" or "#" in the credentials would break the URL
    const user = encodeURIComponent(username)
    const pass = encodeURIComponent(password)
    const mq = new MQ(
      {
        ...options,
        connectionString: `postgres://${user}:${pass}@${host}:${port}/${encodeURIComponent(database)}`,
      },
      onError,
    )
    await mq.start()
    try {
      await declare(mq)
    } catch (error) {
      // Nest never gets the instance, so nothing else would close its connections
      await mq.stop({ close: true, graceful: false })
      throw error
    }
    return mq
  }
}
