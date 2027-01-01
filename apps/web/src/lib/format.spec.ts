import { describe, expect, it } from "vitest"
import { formatCountdown, formatCryptoAmountUp, truncateMiddle } from "./format"

describe("apps/web formatters", () => {
  it("rounds crypto amounts UP so customers never underpay due to display truncation", () => {
    expect(formatCryptoAmountUp("0.123456781", 8)).toBe("0.12345679")
    expect(formatCryptoAmountUp("1.50000000", 8)).toBe("1.5")
    expect(formatCryptoAmountUp("2", 8)).toBe("2")
    expect(formatCryptoAmountUp("0.0000000001", 8)).toBe("0.00000001")
  })

  it("formats countdown durations cleanly", () => {
    expect(formatCountdown(0)).toBe("00:00")
    expect(formatCountdown(-5000)).toBe("00:00")
    expect(formatCountdown(65_000)).toBe("01:05")
    expect(formatCountdown(3_661_000)).toBe("01:01:01")
  })

  it("truncates long hashes and addresses while keeping short values intact", () => {
    expect(truncateMiddle("short")).toBe("short")
    expect(truncateMiddle("0x1234567890abcdef1234567890abcdef12345678", 8, 6)).toBe("0x123456...345678")
  })
})
