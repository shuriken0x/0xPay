"use client"

import { webApi } from "@/lib/api"
import {
  BaseCurrencyConverter,
  CURRENCY_COOKIE_NAME,
  DEFAULT_FIAT_CURRENCY,
  DEFAULT_PRICES_DATA,
  FIAT_CURRENCIES,
  FIAT_CURRENCY_META,
  FiatCurrency,
  isFiatCurrency,
  type PricesData,
  type Token,
} from "@share"
import { useQuery } from "@tanstack/react-query"
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react"

class ClientCurrencyConverter extends BaseCurrencyConverter {
  constructor(prices: PricesData) {
    super()
    this.prices = prices
  }
}

export interface CurrencyContextValue {
  currency: FiatCurrency
  setCurrency: (currency: FiatCurrency) => void
  prices: PricesData
  convert: (value: number | string, from: FiatCurrency | Token, to?: FiatCurrency | Token) => number
  getPrice: (from: FiatCurrency | Token, to?: FiatCurrency | Token) => number
  formatFiat: (amount: number | string, from?: FiatCurrency | Token, target?: FiatCurrency) => string
}

const DEFAULT_CONVERTER = new ClientCurrencyConverter(DEFAULT_PRICES_DATA)

function formatCurrencyValue(value: number, target: FiatCurrency): string {
  const locale = target === FiatCurrency.RUB ? "ru-RU" : target === FiatCurrency.EUR ? "de-DE" : "en-US"
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: target,
    maximumFractionDigits: 2,
    minimumFractionDigits: 2,
  }).format(Number.isFinite(value) ? value : 0)
}

const CurrencyContext = createContext<CurrencyContextValue>({
  currency: DEFAULT_FIAT_CURRENCY,
  setCurrency: () => undefined,
  prices: DEFAULT_PRICES_DATA,
  convert: (value, from, to = DEFAULT_FIAT_CURRENCY) =>
    DEFAULT_CONVERTER.convert(Number(value) || 0, from, to).toNumber(),
  getPrice: (from, to = DEFAULT_FIAT_CURRENCY) => DEFAULT_CONVERTER.getPrice(from, to).toNumber(),
  formatFiat: (amount, from = DEFAULT_FIAT_CURRENCY, target = DEFAULT_FIAT_CURRENCY) => {
    const num = Number(amount) || 0
    const converted = from === target ? num : DEFAULT_CONVERTER.convert(num, from, target).toNumber()
    return formatCurrencyValue(converted, target)
  },
})

function writeCurrencyCookie(currency: FiatCurrency) {
  if (typeof document === "undefined") return
  document.cookie = `${CURRENCY_COOKIE_NAME}=${currency}; Path=/; Max-Age=31536000; SameSite=Lax`
}

function readStoredCurrency(): FiatCurrency | null {
  if (typeof window === "undefined") return null
  try {
    const stored = window.localStorage.getItem(CURRENCY_COOKIE_NAME)
    if (isFiatCurrency(stored)) return stored
  } catch {
    // Ignore storage access errors
  }
  const match = document.cookie
    .split("; ")
    .find((entry) => entry.startsWith(`${CURRENCY_COOKIE_NAME}=`))
    ?.slice(CURRENCY_COOKIE_NAME.length + 1)
  return isFiatCurrency(match) ? match : null
}

export function CurrencyProvider({ children }: { children: ReactNode }) {
  const [currency, setCurrencyState] = useState<FiatCurrency>(DEFAULT_FIAT_CURRENCY)

  useEffect(() => {
    const stored = readStoredCurrency()
    if (!stored) return
    writeCurrencyCookie(stored)
    const timer = window.setTimeout(() => setCurrencyState(stored), 0)
    return () => window.clearTimeout(timer)
  }, [])

  const setCurrency = useCallback((next: FiatCurrency) => {
    setCurrencyState(next)
    try {
      window.localStorage.setItem(CURRENCY_COOKIE_NAME, next)
    } catch {
      // Ignore storage access errors
    }
    writeCurrencyCookie(next)
  }, [])

  const { data } = useQuery({
    queryKey: ["currency-converter", "prices"],
    queryFn: () => webApi.getCurrencyPrices(),
    staleTime: 5 * 60_000,
  })

  const prices = data?.prices ?? DEFAULT_PRICES_DATA
  const converter = useMemo(() => new ClientCurrencyConverter(prices), [prices])

  const convert = useCallback(
    (value: number | string, from: FiatCurrency | Token, to: FiatCurrency | Token = currency) =>
      converter.convert(Number(value) || 0, from, to).toNumber(),
    [converter, currency],
  )

  const getPrice = useCallback(
    (from: FiatCurrency | Token, to: FiatCurrency | Token = currency) => converter.getPrice(from, to).toNumber(),
    [converter, currency],
  )

  const formatFiat = useCallback(
    (amount: number | string, from: FiatCurrency | Token = currency, target: FiatCurrency = currency) => {
      const numeric = Number(amount) || 0
      const converted = from === target ? numeric : converter.convert(numeric, from, target).toNumber()
      return formatCurrencyValue(converted, target)
    },
    [converter, currency],
  )

  const value = useMemo<CurrencyContextValue>(
    () => ({ currency, setCurrency, prices, convert, getPrice, formatFiat }),
    [currency, setCurrency, prices, convert, getPrice, formatFiat],
  )

  return <CurrencyContext.Provider value={value}>{children}</CurrencyContext.Provider>
}

export function useCurrency() {
  return useContext(CurrencyContext)
}

export function CurrencySwitcher() {
  const { currency, setCurrency } = useCurrency()

  return (
    <div
      role="group"
      aria-label="Display currency"
      className="border-border bg-muted inline-flex items-center gap-0.5 rounded-lg border p-0.5"
    >
      {FIAT_CURRENCIES.map((code) => {
        const meta = FIAT_CURRENCY_META[code]
        const active = currency === code
        return (
          <button
            key={code}
            type="button"
            aria-pressed={active}
            onClick={() => setCurrency(code)}
            className={`rounded-md px-2 py-1 text-[11px] font-semibold ${
              active ? "bg-card text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {meta.symbol} {meta.label}
          </button>
        )
      })}
    </div>
  )
}
