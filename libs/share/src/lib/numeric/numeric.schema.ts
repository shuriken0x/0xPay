import { z } from "zod"

import { Numeric, type NumericInput } from "./numeric"

const NUMERIC_PATTERN = /^-?\d+(\.\d+)?$/

/**
 * Decimal string in canonical form ("01.50" -> "1.5"). Input and output are both strings,
 * so one schema serves forms, HTTP and the database.
 */
export function zNumeric() {
  return (
    z
      .string()
      .trim()
      .max(100, { error: "numeric.too_long", abort: true })
      // abort: the checks below would throw on a non-numeric string
      .regex(NUMERIC_PATTERN, { error: "numeric.invalid", abort: true })
      .overwrite((value) => new Numeric(value).toFixed())
  )
}

// Checks for `zNumeric().check(...)`

export const gt = (min: NumericInput) => z.refine<string>((v) => new Numeric(v).gt(min), "numeric.too_small")

export const gte = (min: NumericInput) => z.refine<string>((v) => new Numeric(v).gte(min), "numeric.too_small")

export const lt = (max: NumericInput) => z.refine<string>((v) => new Numeric(v).lt(max), "numeric.too_big")

export const lte = (max: NumericInput) => z.refine<string>((v) => new Numeric(v).lte(max), "numeric.too_big")

/** Rejects extra decimal places instead of rounding them away */
export const maxScale = (scale: number) =>
  z.refine<string>((v) => new Numeric(v).decimalPlaces() <= scale, "numeric.too_precise")
