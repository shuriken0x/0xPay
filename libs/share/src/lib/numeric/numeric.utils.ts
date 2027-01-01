import { Numeric, type NumericInput, type NumericRounding } from "./numeric"

/**
 * ============================================================
 * PERCENT UTILS: operations with percentages
 * ============================================================
 */

/**
 * Percentage of a number
 * getPercentageOf("200", "15") -> Numeric(30)
 */
export function getPercentageOf(value: NumericInput, percent: NumericInput): Numeric {
  return new Numeric(value).times(percent).div(100)
}

/**
 * What percentage `part` is of `whole`
 * whatPercentIs("30", "200") -> Numeric(15)
 */
export function whatPercentIs(part: NumericInput, whole: NumericInput): Numeric {
  const wholeDecimal = new Numeric(whole)
  if (wholeDecimal.isZero()) return new Numeric(0)
  return new Numeric(part).div(wholeDecimal).times(100)
}

/**
 * Percentage change between the old and the new value.
 * Growth -> positive number, decline -> negative.
 * Returns null when there is no base to compare with (old = 0, new != 0)
 * getPercentageChange("100", "120") -> Numeric(20)
 * getPercentageChange("100", "80")  -> Numeric(-20)
 */
export function getPercentageChange(oldValue: NumericInput, newValue: NumericInput): Numeric | null {
  const oldDecimal = new Numeric(oldValue)
  const newDecimal = new Numeric(newValue)

  if (oldDecimal.isZero()) return newDecimal.isZero() ? new Numeric(0) : null

  return newDecimal.minus(oldDecimal).div(oldDecimal.abs()).times(100)
}

/**
 * Symmetric difference between two numbers in percent
 * (doesn't depend on which number is the "base")
 */
export function getPercentageDifference(a: NumericInput, b: NumericInput): Numeric {
  const aDecimal = new Numeric(a)
  const bDecimal = new Numeric(b)

  if (aDecimal.isZero() && bDecimal.isZero()) return new Numeric(0)

  const average = aDecimal.abs().plus(bDecimal.abs()).div(2)
  return aDecimal.minus(bDecimal).abs().div(average).times(100)
}

/**
 * Add a percentage to a number
 * addPercentage("1000", "20") -> Numeric(1200)
 */
export function addPercentage(value: NumericInput, percent: NumericInput): Numeric {
  const valueDecimal = new Numeric(value)
  return valueDecimal.plus(getPercentageOf(valueDecimal, percent))
}

/**
 * Subtract a percentage from a number
 * subtractPercentage("1000", "20") -> Numeric(800)
 */
export function subtractPercentage(value: NumericInput, percent: NumericInput): Numeric {
  const valueDecimal = new Numeric(value)
  return valueDecimal.minus(getPercentageOf(valueDecimal, percent))
}

/**
 * ============================================================
 * MONEY UTILS: working with money
 * ============================================================
 */

/** Throws instead of rounding: the caller picks the rounding mode with `roundTo` */
function assertScale(value: Numeric, decimals: number): void {
  if (!value.isFinite() || value.decimalPlaces() > decimals) {
    throw new RangeError(`Amount ${value.toString()} does not fit ${decimals} decimal places`)
  }
}

/**
 * Major units -> minor units (cents, satoshi, wei)
 * toMinorUnits("19.99", 2) -> 1999n
 */
export function toMinorUnits(amount: NumericInput, decimals: number): bigint {
  const value = new Numeric(amount)
  assertScale(value, decimals)
  return BigInt(value.times(new Numeric(10).pow(decimals)).toFixed(0))
}

/**
 * Minor units -> major units
 * fromMinorUnits(1999n, 2) -> Numeric(19.99)
 */
export function fromMinorUnits(units: bigint, decimals: number): Numeric {
  return new Numeric(units).div(new Numeric(10).pow(decimals))
}

/**
 * Round to N decimal places with an explicit mode
 * roundTo("1.005", 2, Numeric.ROUND_HALF_UP) -> Numeric(1.01)
 * roundTo("1.009", 2, Numeric.ROUND_DOWN)    -> Numeric(1)
 */
export function roundTo(value: NumericInput, decimals: number, rounding: NumericRounding): Numeric {
  return new Numeric(value).toDecimalPlaces(decimals, rounding)
}

/**
 * Display only. The value goes to Intl as a string, so large amounts keep their digits
 * formatCurrency("1999.5", "RUB") -> "1 999,50 ₽"
 */
export function formatCurrency(value: NumericInput, currency = "RUB", locale = "ru-RU"): string {
  return new Intl.NumberFormat(locale, { style: "currency", currency }).format(
    new Numeric(value).toFixed() as `${number}`,
  )
}

/**
 * Display only, for assets that Intl has no currency code for (USDT, ETH).
 * Truncates, so a balance is never shown larger than it is
 * formatAsset("1.2345678", "USDT", 6) -> "1,234567 USDT"
 */
export function formatAsset(value: NumericInput, symbol: string, decimals: number, locale = "ru-RU"): string {
  const truncated = roundTo(value, decimals, Numeric.ROUND_DOWN).toFixed()
  const formatted = new Intl.NumberFormat(locale, { maximumFractionDigits: decimals }).format(truncated as `${number}`)
  return `${formatted} ${symbol}`
}

/**
 * Split an amount into N parts that always add up to the amount
 * (the remainder goes to the first parts)
 * splitEvenly("100", 3, 2) -> [Numeric(33.34), Numeric(33.33), Numeric(33.33)]
 */
export function splitEvenly(amount: NumericInput, parts: number, decimals: number): Numeric[] {
  if (!Number.isSafeInteger(parts) || parts < 1) throw new RangeError("parts must be a positive integer")

  const value = new Numeric(amount)
  assertScale(value, decimals)

  const factor = new Numeric(10).pow(decimals)
  const units = value.abs().times(factor)
  const base = units.divToInt(parts)
  const remainder = units.minus(base.times(parts)).toNumber()
  const sign = value.isNegative() ? -1 : 1

  return Array.from({ length: parts }, (_, i) =>
    base
      .plus(i < remainder ? 1 : 0)
      .times(sign)
      .div(factor),
  )
}

/**
 * Clamps a number to [min, max]
 * Useful for validating rates, limits, discounts
 * clamp("150", "0", "100") -> Numeric(100)
 */
export function clamp(value: NumericInput, min: NumericInput, max: NumericInput): Numeric {
  return Numeric.min(Numeric.max(new Numeric(value), min), max)
}

/**
 * ============================================================
 * INTEREST & LOAN UTILS: interest on deposits/loans
 * ============================================================
 */

/**
 * Simple interest: A = P * (1 + r * t)
 */
export function calculateSimpleInterest(
  principal: NumericInput,
  annualRatePercent: NumericInput,
  years: NumericInput,
): Numeric {
  const rate = new Numeric(annualRatePercent).div(100)
  return new Numeric(principal).times(new Numeric(1).plus(rate.times(years)))
}

/**
 * Monthly annuity loan payment
 */
export function calculateLoanPayment(
  principal: NumericInput,
  annualRatePercent: NumericInput,
  months: NumericInput,
): Numeric {
  const monthlyRate = new Numeric(annualRatePercent).div(100).div(12)
  const monthsDecimal = new Numeric(months)

  if (monthlyRate.isZero()) {
    return new Numeric(principal).div(monthsDecimal)
  }

  const numerator = new Numeric(principal).times(monthlyRate)
  const denominator = new Numeric(1).minus(new Numeric(1).plus(monthlyRate).pow(monthsDecimal.negated()))

  return numerator.div(denominator)
}
