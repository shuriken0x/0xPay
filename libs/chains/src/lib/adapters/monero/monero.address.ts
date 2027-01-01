export type MoneroNetworkVariant = "mainnet" | "stagenet" | "testnet"

const BASE58_CHARS = "[1-9A-HJ-NP-Za-km-z]"
const MAINNET_REGEX = new RegExp(`^([48]${BASE58_CHARS}{94}|4${BASE58_CHARS}{105})$`)
const STAGENET_REGEX = new RegExp(`^([57]${BASE58_CHARS}{94}|5${BASE58_CHARS}{105})$`)
const TESTNET_REGEX = new RegExp(`^([9AB]${BASE58_CHARS}{94}|9${BASE58_CHARS}{105})$`)

export function isValidMoneroAddress(address: string, variant: MoneroNetworkVariant = "mainnet"): boolean {
  if (variant === "stagenet") return STAGENET_REGEX.test(address)
  if (variant === "testnet") return TESTNET_REGEX.test(address)
  return MAINNET_REGEX.test(address)
}
