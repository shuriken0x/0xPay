import { FiatCurrency, isFiatCurrency } from "../fiat-currency.enum"
import { Numeric } from "../numeric/numeric"
import { isToken, Token } from "../token.enum"

export type PricesData = Record<Token, Record<FiatCurrency, string>>

export type HistoricalPricesData = Record<Token, [number, number][]>

export type BaseCoinId =
  | "bitcoin"
  | "ethereum"
  | "tether"
  | "tron"
  | "monero"
  | "the-open-network"
  | "solana"
  | "binancecoin"
  | "polygon-ecosystem-token"
  | "usd-coin"
  | "litecoin"
  | "dai"
  | "ripple"
  | "arbitrum"
  | "avalanche-2"
  | "optimism"
  | "dogecoin"
  | "chainlink"
  | "usds"

export type VsCurrencyType = "rub" | "usd" | "eur"

export const DEFAULT_PRICES_DATA: PricesData = {
  [Token.BTC]: { [FiatCurrency.RUB]: "8550000", [FiatCurrency.USD]: "90000", [FiatCurrency.EUR]: "82800" },
  [Token.ETH]: { [FiatCurrency.RUB]: "285000", [FiatCurrency.USD]: "3000", [FiatCurrency.EUR]: "2760" },
  [Token.USDT]: { [FiatCurrency.RUB]: "95", [FiatCurrency.USD]: "1", [FiatCurrency.EUR]: "0.92" },
  [Token.USDC]: { [FiatCurrency.RUB]: "95", [FiatCurrency.USD]: "1", [FiatCurrency.EUR]: "0.92" },
  [Token.USDS]: { [FiatCurrency.RUB]: "95", [FiatCurrency.USD]: "1", [FiatCurrency.EUR]: "0.92" },
  [Token.DAI]: { [FiatCurrency.RUB]: "95", [FiatCurrency.USD]: "1", [FiatCurrency.EUR]: "0.92" },
  [Token.BNB]: { [FiatCurrency.RUB]: "57000", [FiatCurrency.USD]: "600", [FiatCurrency.EUR]: "552" },
  [Token.SOL]: { [FiatCurrency.RUB]: "17100", [FiatCurrency.USD]: "180", [FiatCurrency.EUR]: "165.6" },
  [Token.XMR]: { [FiatCurrency.RUB]: "19000", [FiatCurrency.USD]: "200", [FiatCurrency.EUR]: "184" },
  [Token.LTC]: { [FiatCurrency.RUB]: "9500", [FiatCurrency.USD]: "100", [FiatCurrency.EUR]: "92" },
  [Token.AVAX]: { [FiatCurrency.RUB]: "3325", [FiatCurrency.USD]: "35", [FiatCurrency.EUR]: "32.2" },
  [Token.GRAM]: { [FiatCurrency.RUB]: "475", [FiatCurrency.USD]: "5", [FiatCurrency.EUR]: "4.6" },
  [Token.XRP]: { [FiatCurrency.RUB]: "209", [FiatCurrency.USD]: "2.2", [FiatCurrency.EUR]: "2.02" },
  [Token.OP]: { [FiatCurrency.RUB]: "171", [FiatCurrency.USD]: "1.8", [FiatCurrency.EUR]: "1.66" },
  [Token.ARB]: { [FiatCurrency.RUB]: "76", [FiatCurrency.USD]: "0.8", [FiatCurrency.EUR]: "0.74" },
  [Token.POL]: { [FiatCurrency.RUB]: "47.5", [FiatCurrency.USD]: "0.5", [FiatCurrency.EUR]: "0.46" },
  [Token.TRX]: { [FiatCurrency.RUB]: "23.75", [FiatCurrency.USD]: "0.25", [FiatCurrency.EUR]: "0.23" },
  [Token.LINK]: { [FiatCurrency.RUB]: "1425", [FiatCurrency.USD]: "15", [FiatCurrency.EUR]: "13.8" },
  [Token.DOGE]: { [FiatCurrency.RUB]: "19", [FiatCurrency.USD]: "0.2", [FiatCurrency.EUR]: "0.184" },
}

export abstract class BaseCurrencyConverter {
  public prices: PricesData = DEFAULT_PRICES_DATA
  public historicalPrices: HistoricalPricesData = {} as HistoricalPricesData

  public convert(value: string | number | Numeric, from: Token | FiatCurrency, to: Token | FiatCurrency): Numeric {
    if (from === to) {
      return new Numeric(value)
    }
    const price = this.getPrice(from, to)
    return new Numeric(value).mul(price)
  }

  public getPrice(from: FiatCurrency | Token, to: FiatCurrency | Token): Numeric {
    if (from === to) {
      return new Numeric(1)
    }

    const rates = this.prices
    let price: Numeric

    if (isFiatCurrency(from) && isFiatCurrency(to)) {
      price = new Numeric(rates[Token.USDT][to]).div(rates[Token.USDT][from])
    } else if (isToken(from) && isToken(to)) {
      price = new Numeric(rates[from][FiatCurrency.USD]).div(rates[to][FiatCurrency.USD])
    } else if (isToken(from) && isFiatCurrency(to)) {
      price = new Numeric(rates[from][to])
    } else if (isFiatCurrency(from) && isToken(to)) {
      price = new Numeric(1).div(rates[to][from])
    } else {
      throw new Error(`Unsupported currency conversion: ${String(from)} -> ${String(to)}`)
    }

    return price.toDecimalPlaces(18, Numeric.ROUND_HALF_UP)
  }
}
