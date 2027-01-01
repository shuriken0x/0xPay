import ms from "ms"
import { Token } from "./token.enum"

export enum Blockchain {
  Bitcoin = "bitcoin",
  Litecoin = "litecoin",
  Dogecoin = "dogecoin",

  Tron = "tron",

  Ethereum = "ethereum",
  Polygon = "polygon",
  BinanceSmartChain = "bsc",
  Arbitrum = "arbitrum",
  Base = "base",
  Avalanche = "avalanche",
  Optimism = "optimism",

  Solana = "solana",
  TON = "ton",
  Ripple = "ripple",

  Monero = "monero",
}

export type ChainFamily = "evm" | "utxo" | "solana" | "tron" | "ton" | "ripple" | "monero"

export const BlockchainFamily: Record<Blockchain, ChainFamily> = {
  [Blockchain.Bitcoin]: "utxo",
  [Blockchain.Litecoin]: "utxo",
  [Blockchain.Dogecoin]: "utxo",
  [Blockchain.Ethereum]: "evm",
  [Blockchain.Polygon]: "evm",
  [Blockchain.BinanceSmartChain]: "evm",
  [Blockchain.Arbitrum]: "evm",
  [Blockchain.Base]: "evm",
  [Blockchain.Avalanche]: "evm",
  [Blockchain.Optimism]: "evm",
  [Blockchain.Solana]: "solana",
  [Blockchain.Tron]: "tron",
  [Blockchain.TON]: "ton",
  [Blockchain.Ripple]: "ripple",
  [Blockchain.Monero]: "monero",
}

export const BlockchainSort: Record<Blockchain, number> = {
  [Blockchain.Ethereum]: 1,
  [Blockchain.Tron]: 2,
  [Blockchain.BinanceSmartChain]: 3,
  [Blockchain.Polygon]: 4,
  [Blockchain.TON]: 5,
  [Blockchain.Solana]: 6,
  [Blockchain.Bitcoin]: 7,
  [Blockchain.Litecoin]: 8,
  [Blockchain.Ripple]: 9,
  [Blockchain.Arbitrum]: 10,
  [Blockchain.Base]: 11,
  [Blockchain.Avalanche]: 12,
  [Blockchain.Optimism]: 13,
  [Blockchain.Monero]: 14,
  [Blockchain.Dogecoin]: 15,
}

export const BlockchainFormat: Record<Blockchain, string> = {
  bitcoin: "Bitcoin",
  bsc: "BSC",
  ethereum: "Ethereum",
  litecoin: "Litecoin",
  polygon: "Polygon",
  ripple: "Ripple",
  solana: "Solana",
  ton: "TON",
  tron: "TRON",
  arbitrum: "Arbitrum",
  base: "Base",
  avalanche: "Avalanche",
  optimism: "Optimism",
  monero: "Monero",
  dogecoin: "Doge",
}

export type EVMBlockchain =
  | Blockchain.Ethereum
  | Blockchain.Polygon
  | Blockchain.BinanceSmartChain
  | Blockchain.Arbitrum
  | Blockchain.Base
  | Blockchain.Avalanche
  | Blockchain.Optimism

export type BVMBlockchain = Blockchain.Bitcoin | Blockchain.Litecoin | Blockchain.Dogecoin

export const RequiredConfirmations: Record<Blockchain, number> = {
  bitcoin: 1,
  tron: 5,
  ethereum: 12,
  polygon: 25,
  bsc: 10,
  ton: 1,
  solana: 32,
  litecoin: 12,
  ripple: 1,
  arbitrum: 50,
  base: 10,
  avalanche: 10,
  optimism: 10,
  monero: 10,
  dogecoin: 6,
}

export type NativeToken =
  | Token.BTC
  | Token.TRX
  | Token.ETH
  | Token.BNB
  | Token.POL
  | Token.GRAM
  | Token.SOL
  | Token.LTC
  | Token.XRP
  | Token.AVAX
  | Token.DOGE
  | Token.XMR

export const BlockTime: Record<Blockchain, number> = {
  bitcoin: ms("10m"),
  tron: ms("3s"),
  ethereum: ms("12s"),
  polygon: ms("1.75s"),
  bsc: ms("3s"),
  ton: ms("400ms"),
  solana: ms("400ms"),
  litecoin: ms("2.5m"),
  ripple: ms("3s"),
  arbitrum: ms("250ms"),
  base: ms("2s"),
  avalanche: ms("2s"),
  optimism: ms("2s"),
  monero: ms("2m"),
  dogecoin: ms("1m"),
}
