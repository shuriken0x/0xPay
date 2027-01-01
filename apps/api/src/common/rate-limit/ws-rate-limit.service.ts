import { RedisService } from "@liaoliaots/nestjs-redis"
import { Inject, Injectable } from "@nestjs/common"
import { WsException } from "@nestjs/websockets"
import { ErrorCode } from "@share"
import { Role } from "@share/entities"
import { RateLimiterMemory, RateLimiterRedis, RateLimiterRes } from "rate-limiter-flexible"
import type { Socket } from "socket.io"
import { createWsClientIpResolver } from "./ws-client-ip"
import {
  WS_RATE_LIMIT_OPTIONS,
  type WsRateLimitModuleOptions,
  type WsRateLimitUser,
  type WsRoleLimit,
} from "./ws-rate-limit.types"

/** Enforces per-role WebSocket rate limits backed by Redis with an in-memory insurance limiter. */
@Injectable()
export class WsRateLimitService {
  private readonly limiters = new Map<Role, RateLimiterRedis>()
  private readonly fallbackLimiter: RateLimiterRedis
  private readonly resolveIp: (client: Socket) => string

  constructor(
    @Inject(WS_RATE_LIMIT_OPTIONS) private readonly options: WsRateLimitModuleOptions,
    redisService: RedisService,
  ) {
    const redis = redisService.getOrThrow(options.redisNamespace)
    const basePrefix = options.keyPrefix ?? "ws_rl"
    this.resolveIp = createWsClientIpResolver(options.ip)

    for (const [role, limit] of Object.entries(options.limits) as Array<[Role, WsRoleLimit | undefined]>) {
      if (!limit) continue
      this.limiters.set(role, this.createLimiter(redis, `${basePrefix}:${role}`, limit))
    }

    const normalLimiter = this.limiters.get(Role.Normal)
    if (!normalLimiter) {
      throw new Error("WsRateLimitModule requires a rate limit configuration for Role.Normal")
    }
    this.fallbackLimiter = normalLimiter
  }

  /** Consumes `cost` points for the authenticated user or client IP, throwing `WsException` when exceeded. */
  async consume(client: Socket, cost = 1): Promise<void> {
    const user = (client.data as { user?: WsRateLimitUser } | undefined)?.user
    const limiter = (user?.role ? this.limiters.get(user.role) : undefined) ?? this.fallbackLimiter
    const key = this.options.getKey?.(client, user) ?? (user?.id ? `u:${user.id}` : `ip:${this.resolveIp(client)}`)

    try {
      await limiter.consume(key, cost)
    } catch (error) {
      if (error instanceof RateLimiterRes) {
        throw new WsException({
          errorCode: ErrorCode.RATE_LIMITED,
          message: { wait: error.msBeforeNext },
        })
      }
      throw error
    }
  }

  private createLimiter(storeClient: unknown, keyPrefix: string, limit: WsRoleLimit): RateLimiterRedis {
    const insuranceLimiter = new RateLimiterMemory({
      keyPrefix: `${keyPrefix}:ins`,
      points: limit.points,
      duration: limit.duration,
      blockDuration: limit.blockDuration,
    })

    return new RateLimiterRedis({
      storeClient,
      keyPrefix,
      points: limit.points,
      duration: limit.duration,
      blockDuration: limit.blockDuration,
      rejectIfRedisNotReady: true,
      insuranceLimiter,
    })
  }
}
