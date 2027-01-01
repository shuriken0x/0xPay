import ms from "ms"
import type { Settings } from "./settings.loader"

export type DatabaseConnectionConfig = {
  host: string
  port: number
  username: string
  password: string
  database: string
}

export function databaseConfig(settings: Settings): DatabaseConnectionConfig {
  return {
    host: settings.postgres.host,
    port: settings.postgres.port,
    username: settings.postgres.user,
    password: settings.postgres.password,
    database: settings.postgres.db,
  }
}

export function redisDsn(settings: Settings) {
  const { host, port, db } = settings.redis
  return `redis://${host}:${port}/${db}`
}

export function sessionConfig(settings: Settings) {
  return { secret: settings.api.sessionSecret, maxAge: ms("15 days") }
}
