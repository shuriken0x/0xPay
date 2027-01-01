import Redis from "ioredis"

export interface RedisDbConfig {
  host: string
  port: number
  db: number
}

export interface RedisPrefixConfig extends RedisDbConfig {
  prefix: string
}

const SCAN_COUNT = 200

function createRedisClient(config: RedisDbConfig): Redis {
  const client = new Redis({
    host: config.host,
    port: config.port,
    db: config.db,
    lazyConnect: true,
    maxRetriesPerRequest: 3,
    enableReadyCheck: true,
  })
  // Prevent Node from printing unhandled error events on transient disconnects.
  client.on("error", () => undefined)
  return client
}

/** Deletes all Redis keys matching `${prefix}:*` using incremental SCAN + UNLINK. */
export async function deleteRedisKeysByPrefix(config: RedisPrefixConfig): Promise<void> {
  const normalizedPrefix = config.prefix.endsWith(":") ? config.prefix.slice(0, -1) : config.prefix
  const matchPattern = `${normalizedPrefix}:*`
  const client = createRedisClient(config)

  try {
    await client.connect()
    let cursor = "0"
    do {
      const [nextCursor, keys] = await client.scan(cursor, "MATCH", matchPattern, "COUNT", SCAN_COUNT)
      cursor = nextCursor
      if (keys.length > 0) {
        await client.unlink(...keys)
      }
    } while (cursor !== "0")
  } finally {
    await client.quit().catch(() => client.disconnect())
  }
}

/** Flushes a single logical Redis database and closes the connection cleanly. */
export async function flushRedisDb(config: RedisDbConfig): Promise<void> {
  const client = createRedisClient(config)
  try {
    await client.connect()
    await client.flushdb()
  } finally {
    await client.quit().catch(() => client.disconnect())
  }
}
