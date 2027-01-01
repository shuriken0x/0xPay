import type { RedisService } from "@liaoliaots/nestjs-redis"
import type { ExecutionContext } from "@nestjs/common"
import { Reflector } from "@nestjs/core"
import { WsException } from "@nestjs/websockets"
import { ErrorCode } from "@share"
import { Role } from "@share/entities"
import type { Socket } from "socket.io"
import { describe, expect, it, vi } from "vitest"
import { WsRateLimit, WsSkipRateLimit } from "./ws-rate-limit.decorators"
import { WsRateLimitGuard } from "./ws-rate-limit.guard"
import { WsRateLimitService } from "./ws-rate-limit.service"

function createMockRedisService(): RedisService {
  return {
    getOrThrow: () => ({
      // Disconnected status triggers RateLimiterRedis's insuranceLimiter (RateLimiterMemory) immediately.
      status: "end",
      defineCommand: vi.fn(),
    }),
  } as unknown as RedisService
}

function createSocket(user?: { id?: string; role?: Role }, ip = "198.51.100.1"): Socket {
  return {
    data: user ? { user } : {},
    handshake: { headers: {}, address: ip },
  } as unknown as Socket
}

describe("WsRateLimitService", () => {
  it("consumes cost 3 (message) vs cost 1 (read) for normal users and throws WsException when exceeded", async () => {
    const service = new WsRateLimitService(
      {
        limits: {
          [Role.Normal]: { points: 5, duration: 30 },
          [Role.Admin]: { points: 100, duration: 15 },
        },
      },
      createMockRedisService(),
    )

    const client = createSocket({ id: "user-1", role: Role.Normal })

    await expect(service.consume(client, 3)).resolves.toBeUndefined()
    await expect(service.consume(client, 1)).resolves.toBeUndefined()
    await expect(service.consume(client, 1)).resolves.toBeUndefined()

    let caught: unknown
    try {
      await service.consume(client, 1)
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(WsException)
    expect((caught as WsException).getError()).toMatchObject({
      errorCode: ErrorCode.RATE_LIMITED,
      message: { wait: expect.any(Number) },
    })
  })

  it("applies higher limits for admin role", async () => {
    const service = new WsRateLimitService(
      {
        limits: {
          [Role.Normal]: { points: 2, duration: 30 },
          [Role.Admin]: { points: 10, duration: 15 },
        },
      },
      createMockRedisService(),
    )

    const admin = createSocket({ id: "admin-1", role: Role.Admin })
    for (let i = 0; i < 3; i++) {
      await expect(service.consume(admin, 3)).resolves.toBeUndefined()
    }
    await expect(service.consume(admin, 3)).rejects.toBeInstanceOf(WsException)
  })

  it("falls back to Role.Normal limiter for unknown role and IP key when unauthenticated", async () => {
    const service = new WsRateLimitService(
      {
        limits: {
          [Role.Normal]: { points: 2, duration: 30 },
          [Role.Admin]: { points: 50, duration: 15 },
        },
      },
      createMockRedisService(),
    )

    const unknownRoleUser = createSocket({ id: "user-unknown", role: "moderator" as Role })
    await expect(service.consume(unknownRoleUser, 2)).resolves.toBeUndefined()
    await expect(service.consume(unknownRoleUser, 1)).rejects.toBeInstanceOf(WsException)

    const anonA = createSocket(undefined, "203.0.113.10")
    const anonB = createSocket(undefined, "203.0.113.11")
    await expect(service.consume(anonA, 2)).resolves.toBeUndefined()
    await expect(service.consume(anonA, 1)).rejects.toBeInstanceOf(WsException)
    await expect(service.consume(anonB, 1)).resolves.toBeUndefined()
  })
})

describe("WsRateLimitGuard", () => {
  @WsRateLimit(5)
  class ClassCostGateway {
    defaultMethod() {}

    @WsRateLimit(3)
    overrideCost() {}

    @WsSkipRateLimit()
    skippedMethod() {}
  }

  class PlainGateway {
    plainMethod() {}
  }

  function createWsContext(
    targetClass: new () => unknown,
    methodName: string,
    client: Socket,
    type: "ws" | "http" = "ws",
  ): ExecutionContext {
    const handler = targetClass.prototype[methodName] as () => void
    return {
      getType: () => type,
      getClass: () => targetClass,
      getHandler: () => handler,
      switchToWs: () => ({ getClient: () => client }),
    } as unknown as ExecutionContext
  }

  it("skips non-ws contexts", async () => {
    const consume = vi.fn()
    const guard = new WsRateLimitGuard(new Reflector(), { consume } as unknown as WsRateLimitService)

    await expect(guard.canActivate(createWsContext(PlainGateway, "plainMethod", createSocket(), "http"))).resolves.toBe(
      true,
    )
    expect(consume).not.toHaveBeenCalled()
  })

  it("respects @WsRateLimit(cost), @WsSkipRateLimit(), and handler overriding class metadata", async () => {
    const consume = vi.fn().mockResolvedValue(undefined)
    const guard = new WsRateLimitGuard(new Reflector(), { consume } as unknown as WsRateLimitService)
    const client = createSocket({ id: "u1", role: Role.Normal })

    await expect(guard.canActivate(createWsContext(PlainGateway, "plainMethod", client))).resolves.toBe(true)
    expect(consume).toHaveBeenLastCalledWith(client, 1)

    await expect(guard.canActivate(createWsContext(ClassCostGateway, "defaultMethod", client))).resolves.toBe(true)
    expect(consume).toHaveBeenLastCalledWith(client, 5)

    await expect(guard.canActivate(createWsContext(ClassCostGateway, "overrideCost", client))).resolves.toBe(true)
    expect(consume).toHaveBeenLastCalledWith(client, 3)

    consume.mockClear()
    await expect(guard.canActivate(createWsContext(ClassCostGateway, "skippedMethod", client))).resolves.toBe(true)
    expect(consume).not.toHaveBeenCalled()
  })
})
