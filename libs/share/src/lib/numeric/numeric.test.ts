import { describe, expect, it } from "vitest"

import { Numeric } from "./numeric"
import { gt, lte, maxScale, zNumeric } from "./numeric.schema"
import {
  formatAsset,
  formatCurrency,
  fromMinorUnits,
  getPercentageChange,
  splitEvenly,
  toMinorUnits,
} from "./numeric.utils"

const spaces = (s: string) => s.replace(/\s/g, " ")

describe("zNumeric", () => {
  const schema = zNumeric().check(gt("0"), lte("99.999"), maxScale(3))

  it("normalizes valid input", () => {
    expect(schema.parse(" 01.500 ")).toBe("1.5")
    expect(schema.parse("99.999")).toBe("99.999")
  })

  it("rejects instead of throwing or rounding", () => {
    for (const value of ["", "abc", "1e5", "1,5", "+1", "0", "-0", "100", "0.0001", 5, "9".repeat(101)]) {
      expect(schema.safeParse(value).success, String(value)).toBe(false)
    }
  })
})

describe("utils", () => {
  it("keeps uint256 out of exponential notation", () => {
    const max = (2n ** 256n - 1n).toString()
    expect(new Numeric(max).toString()).toBe(max)
  })

  it("converts 18-decimal units without loss", () => {
    expect(toMinorUnits("1.000000000000000001", 18)).toBe(1000000000000000001n)
    expect(fromMinorUnits(1000000000000000001n, 18).toFixed()).toBe("1.000000000000000001")
    expect(() => toMinorUnits("0.001", 2)).toThrow(RangeError)
  })

  it("splits without losing units, including negatives", () => {
    expect(splitEvenly("100", 3, 2).map(String)).toEqual(["33.34", "33.33", "33.33"])
    expect(splitEvenly("-100", 3, 2).map(String)).toEqual(["-33.34", "-33.33", "-33.33"])
    expect(() => splitEvenly("1", 0, 2)).toThrow(RangeError)
  })

  it("formats large values exactly", () => {
    expect(spaces(formatCurrency("12345678901234567.89"))).toBe("12 345 678 901 234 567,89 ₽")
    expect(formatAsset("1.2345678", "USDT", 6)).toBe("1,234567 USDT")
  })

  it("has no percentage change from zero", () => {
    expect(getPercentageChange("0", "5")).toBeNull()
  })
})
