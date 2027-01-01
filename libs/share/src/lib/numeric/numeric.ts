import Decimal from "decimal.js"

export const Numeric = Decimal.clone({
  precision: 78,
  rounding: Decimal.ROUND_HALF_UP,
  // The widest range, so toString() never switches to exponential notation (uint256 has 78 digits)
  toExpNeg: -9e15,
  toExpPos: 9e15,
})

export type Numeric = InstanceType<typeof Numeric>

/** `number` is excluded on purpose: a float may have lost precision before it gets here */
export type NumericInput = string | bigint | Numeric

export type NumericRounding = Decimal.Rounding
