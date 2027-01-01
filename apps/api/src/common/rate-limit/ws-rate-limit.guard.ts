import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common"
import { Reflector } from "@nestjs/core"
import type { Socket } from "socket.io"
import { WS_RATE_LIMIT_METADATA, type WsRateLimitMetadata } from "./ws-rate-limit.decorators"
import { WsRateLimitService } from "./ws-rate-limit.service"

/** Guard that applies `WsRateLimitService` to WebSocket message handlers. */
@Injectable()
export class WsRateLimitGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly rateLimit: WsRateLimitService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== "ws") {
      return true
    }

    const meta = this.reflector.getAllAndOverride<WsRateLimitMetadata | undefined>(WS_RATE_LIMIT_METADATA, [
      context.getHandler(),
      context.getClass(),
    ])
    if (meta?.skip) {
      return true
    }

    const client = context.switchToWs().getClient<Socket>()
    await this.rateLimit.consume(client, meta?.cost ?? 1)
    return true
  }
}
