import { Numeric } from "@share/numeric"

/**
 * Formats a crypto amount for display by rounding UP at the display precision,
 * ensuring customers never underpay an invoice due to truncation.
 */
export function formatCryptoAmountUp(amount: string, maxDecimals = 8): string {
  const value = new Numeric(amount)
  const rounded = value.toFixed(maxDecimals, Numeric.ROUND_UP)
  return rounded.includes(".") ? rounded.replace(/\.?0+$/, "") : rounded
}

/** Formats remaining milliseconds until expiry as `MM:SS` or `HH:MM:SS`. */
export function formatCountdown(remainingMs: number): string {
  const clampedSeconds = Math.max(0, Math.floor(remainingMs / 1000))
  const hours = Math.floor(clampedSeconds / 3600)
  const minutes = Math.floor((clampedSeconds % 3600) / 60)
  const seconds = clampedSeconds % 60
  const pad = (n: number) => String(n).padStart(2, "0")
  return hours > 0 ? `${pad(hours)}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`
}

export function truncateMiddle(value: string, head = 8, tail = 6): string {
  if (value.length <= head + tail + 3) {
    return value
  }
  return `${value.slice(0, head)}...${value.slice(-tail)}`
}
