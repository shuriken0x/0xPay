import type { InjectionToken, ModuleMetadata, OptionalFactoryDependency } from "@nestjs/common"
import type { Role } from "@share/entities"
import type { Socket } from "socket.io"
import type { WsClientIpOptions } from "./ws-client-ip"

export const WS_RATE_LIMIT_OPTIONS = Symbol("WS_RATE_LIMIT_OPTIONS")

/** Per-role WebSocket rate limit budget. */
export interface WsRoleLimit {
  points: number
  duration: number
  blockDuration?: number
}

/** Minimal user payload attached to `client.data.user`. */
export interface WsRateLimitUser {
  id?: string
  role?: Role
}

/** Static configuration for `WsRateLimitModule`. */
export interface WsRateLimitModuleOptions {
  limits: Partial<Record<Role, WsRoleLimit>> & Record<Role.Normal, WsRoleLimit>
  keyPrefix?: string
  redisNamespace?: string
  ip?: WsClientIpOptions
  getKey?: (client: Socket, user: WsRateLimitUser | undefined) => string | undefined
}

/** Async configuration for `WsRateLimitModule`. */
export interface WsRateLimitModuleAsyncOptions extends Pick<ModuleMetadata, "imports"> {
  inject?: Array<InjectionToken | OptionalFactoryDependency>
  useFactory: (...args: any[]) => WsRateLimitModuleOptions | Promise<WsRateLimitModuleOptions>
}
