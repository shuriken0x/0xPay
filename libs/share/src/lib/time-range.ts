import { z } from "zod"
import { NeverError } from "./errors"

export enum TimeInterval {
  Hour = "hour",
  Day = "day",
  Week = "week",
  Month = "month",
}

export const TIME_RANGE_PRESETS = ["24h", "7d", "30d", "90d", "1y"] as const
export type TimeRangePreset = (typeof TIME_RANGE_PRESETS)[number]

export const MAX_TIME_RANGE_BUCKETS = 400

const INTERVAL_MS: Record<TimeInterval, number> = {
  [TimeInterval.Hour]: 3600e3,
  [TimeInterval.Day]: 86400e3,
  [TimeInterval.Week]: 7 * 86400e3,
  [TimeInterval.Month]: 28 * 86400e3,
}

function startOfUtcDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
}

function startOfUtcMonth(date: Date, monthOffset = 0): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + monthOffset, 1))
}

export function estimateBucketCount(from: Date, to: Date, interval: TimeInterval): number {
  const unitMs = INTERVAL_MS[interval]
  return Math.ceil((to.getTime() - from.getTime()) / unitMs) + 1
}

export const timeRangeQuerySchema = z
  .object({
    from: z.coerce.date(),
    to: z.coerce.date(),
    interval: z.enum(TimeInterval),
  })
  .refine(({ from, to }) => to.getTime() > from.getTime(), {
    message: "[to] must be greater than [from]",
  })
  .refine(({ from, to, interval }) => estimateBucketCount(from, to, interval) <= MAX_TIME_RANGE_BUCKETS, {
    message: `Requested range exceeds maximum of ${MAX_TIME_RANGE_BUCKETS} buckets`,
  })

export type TimeRangeQuery = z.infer<typeof timeRangeQuerySchema>

export function resolveTimeRange(preset: TimeRangePreset, now = new Date()): TimeRangeQuery {
  const inclusiveTo = new Date(now.getTime() + 1000)

  switch (preset) {
    case "24h":
      return {
        from: new Date(now.getTime() - 24 * INTERVAL_MS[TimeInterval.Hour]),
        to: now,
        interval: TimeInterval.Hour,
      }
    case "7d":
      return {
        from: startOfUtcDay(new Date(now.getTime() - 6 * INTERVAL_MS[TimeInterval.Day])),
        to: inclusiveTo,
        interval: TimeInterval.Day,
      }
    case "30d":
      return {
        from: startOfUtcDay(new Date(now.getTime() - 29 * INTERVAL_MS[TimeInterval.Day])),
        to: inclusiveTo,
        interval: TimeInterval.Day,
      }
    case "90d":
      return {
        from: startOfUtcDay(new Date(now.getTime() - 89 * INTERVAL_MS[TimeInterval.Day])),
        to: inclusiveTo,
        interval: TimeInterval.Day,
      }
    case "1y":
      return {
        from: startOfUtcMonth(now, -11),
        to: inclusiveTo,
        interval: TimeInterval.Month,
      }
    default:
      throw new NeverError(preset)
  }
}
