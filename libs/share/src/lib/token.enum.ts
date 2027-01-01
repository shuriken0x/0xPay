export enum Token {
  ETH = "ETH",
  BTC = "BTC",
  TRX = "TRX",
  XMR = "XMR",
  SOL = "SOL",
  GRAM = "GRAM",
  BNB = "BNB",
  POL = "POL",
  USDT = "USDT",
  USDC = "USDC",
  LTC = "LTC",
  DAI = "DAI",
  XRP = "XRP",
  ARB = "ARB",
  AVAX = "AVAX",
  OP = "OP",
  USDS = "USDS",
  LINK = "LINK",
  DOGE = "DOGE",
}

const TOKEN_VALUES = new Set<string>(Object.values(Token))

export function isToken(value: unknown): value is Token {
  return typeof value === "string" && TOKEN_VALUES.has(value)
}
