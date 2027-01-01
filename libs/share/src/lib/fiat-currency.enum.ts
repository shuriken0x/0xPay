export enum FiatCurrency {
  RUB = "RUB",
  USD = "USD",
  EUR = "EUR",
}

export const FIAT_CURRENCIES = [FiatCurrency.RUB, FiatCurrency.USD, FiatCurrency.EUR] as const

export const CURRENCY_COOKIE_NAME = "currency"

export const DEFAULT_FIAT_CURRENCY = FiatCurrency.USD

export function isFiatCurrency(value: unknown): value is FiatCurrency {
  return typeof value === "string" && (FIAT_CURRENCIES as readonly string[]).includes(value)
}

export const FIAT_CURRENCY_META: Record<FiatCurrency, { code: FiatCurrency; symbol: string; label: string }> = {
  [FiatCurrency.RUB]: { code: FiatCurrency.RUB, symbol: "₽", label: "RUB" },
  [FiatCurrency.USD]: { code: FiatCurrency.USD, symbol: "$", label: "USD" },
  [FiatCurrency.EUR]: { code: FiatCurrency.EUR, symbol: "€", label: "EUR" },
}
