import { SetMetadata } from "@nestjs/common"

export const WS_RATE_LIMIT_METADATA = "ws_rate_limit:meta"

/** Metadata attached by `@WsRateLimit()` and `@WsSkipRateLimit()`. */
export interface WsRateLimitMetadata {
  cost?: number
  skip?: boolean
}

/**
 * Configures the rate-limit point cost for a WebSocket gateway or message handler.
 * Defaults to `1` point per event.
 */
export function WsRateLimit(cost: number | { cost: number } = 1) {
  const resolvedCost = typeof cost === "number" ? cost : cost.cost
  return SetMetadata(WS_RATE_LIMIT_METADATA, { cost: resolvedCost } satisfies WsRateLimitMetadata)
}

/** Exempts a WebSocket gateway or message handler from `WsRateLimitGuard`. */
export function WsSkipRateLimit() {
  return SetMetadata(WS_RATE_LIMIT_METADATA, { skip: true } satisfies WsRateLimitMetadata)
}
