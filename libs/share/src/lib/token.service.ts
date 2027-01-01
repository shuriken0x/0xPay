import { Blockchain, type NativeToken } from "./blockchain.enum"
import { NeverError } from "./errors"
import { Numeric } from "./numeric"
import { Token } from "./token.enum"

export type TokenNetworkMetadata = {
  readonly contract: string | null
  readonly decimals: number
}

export class TokenService {
  public static readonly networks: Record<Blockchain, Partial<Record<Token, TokenNetworkMetadata>>> = {
    bitcoin: {
      BTC: { contract: null, decimals: 8 },
    },
    litecoin: {
      LTC: { contract: null, decimals: 8 },
    },
    dogecoin: {
      DOGE: { contract: null, decimals: 8 },
    },
    tron: {
      TRX: { contract: null, decimals: 6 },
      USDT: { contract: "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t", decimals: 6 },
    },
    ethereum: {
      ETH: { contract: null, decimals: 18 },
      USDT: { contract: "0xdac17f958d2ee523a2206206994597c13d831ec7", decimals: 6 },
      USDC: { contract: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", decimals: 6 },
      DAI: { contract: "0x6b175474e89094c44da98b954eedeac495271d0f", decimals: 18 },
      USDS: { contract: "0xdc035d45d973e3ec169d2276ddab16f1e407384f", decimals: 18 },
      LINK: { contract: "0x514910771af9ca656af840dff83e8264ecf986ca", decimals: 18 },
    },
    bsc: {
      BNB: { contract: null, decimals: 18 },
      USDT: { contract: "0x55d398326f99059ff775485246999027b3197955", decimals: 18 },
      USDC: { contract: "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d", decimals: 18 },
      DAI: { contract: "0x1af3f329e8be154074d8769d1ffa4ee058b1dbc3", decimals: 18 },
    },
    polygon: {
      POL: { contract: null, decimals: 18 },
      USDT: { contract: "0xc2132d05d31c914a87c6611c10748aeb04b58e8f", decimals: 6 },
      USDC: { contract: "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359", decimals: 6 },
      DAI: { contract: "0x8f3cf7ad23cd3cadbd9735aff958023239c6a063", decimals: 18 },
    },
    arbitrum: {
      ETH: { contract: null, decimals: 18 },
      USDT: { contract: "0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9", decimals: 6 },
      USDC: { contract: "0xaf88d065e77c8cc2239327c5edb3a432268e5831", decimals: 6 },
      ARB: { contract: "0x912ce59144191c1204e64559fe8253a0e49e6548", decimals: 18 },
    },
    base: {
      ETH: { contract: null, decimals: 18 },
      USDT: { contract: "0xfde4c96c8593536e31f229ea8f37b2ada2699bb2", decimals: 6 },
      USDC: { contract: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", decimals: 6 },
    },
    avalanche: {
      AVAX: { contract: null, decimals: 18 },
      USDT: { contract: "0x9702230a8ea53601f5cd2dc00fdbc13d4df4a8c7", decimals: 6 },
      USDC: { contract: "0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e", decimals: 6 },
    },
    optimism: {
      ETH: { contract: null, decimals: 18 },
      USDT: { contract: "0x94b008aa00579c1307b0ef2c499ad98a8ce58e58", decimals: 6 },
      USDC: { contract: "0x0b2c639c533813f4aa9d7837caf62653d097ff85", decimals: 6 },
      OP: { contract: "0x4200000000000000000000000000000000000042", decimals: 18 },
    },
    solana: {
      SOL: { contract: null, decimals: 9 },
      USDT: { contract: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", decimals: 6 },
      USDC: { contract: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", decimals: 6 },
    },
    ton: {
      GRAM: { contract: null, decimals: 9 },
      USDT: { contract: "UQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_p0p", decimals: 6 },
    },
    ripple: {
      XRP: { contract: null, decimals: 6 },
    },
    monero: {
      XMR: { contract: null, decimals: 12 },
    },
  }

  public static getContractAddress(token: Token, blockchain: Blockchain): string | null {
    const entry = this.networks[blockchain][token]
    if (entry === undefined) {
      throw new Error(`Unsupported token/blockchain pair: ${token} on ${blockchain}`)
    }
    return entry.contract
  }

  public static getToken(contract: string | null, blockchain: Blockchain): Token {
    const normalized = contract === null ? null : contract.toLowerCase()
    const entries = Object.entries(this.networks[blockchain]) as Array<[Token, TokenNetworkMetadata]>

    for (const [token, metadata] of entries) {
      if (normalized === null && metadata.contract === null) {
        return token
      }
      if (normalized !== null && metadata.contract !== null && metadata.contract.toLowerCase() === normalized) {
        return token
      }
    }

    throw new Error(`Unsupported token contract "${String(contract)}" on ${blockchain}`)
  }

  public static getDecimals(token: Token, blockchain: Blockchain): number {
    const metadata = this.networks[blockchain][token]
    if (!metadata) {
      throw new Error(`No decimals found for ${token} on ${blockchain}`)
    }
    return metadata.decimals
  }

  public static getNativeToken(blockchain: Blockchain): NativeToken {
    const entries = Object.entries(this.networks[blockchain]) as Array<[Token, TokenNetworkMetadata]>
    for (const [token, metadata] of entries) {
      if (metadata.contract === null) {
        return token as NativeToken
      }
    }
    throw new Error(`No native token found for blockchain: ${blockchain}`)
  }

  public static isNativeToken(token: Token, blockchain: Blockchain): token is NativeToken {
    return this.getNativeToken(blockchain) === token
  }

  public static isValidTokenAndBlockchainPair({
    token,
    blockchain,
  }: {
    token: Token
    blockchain: Blockchain
  }): boolean {
    return this.networks[blockchain][token] !== undefined
  }

  public static getContractAddresses(blockchain: Blockchain): string[] {
    return Object.values(this.networks[blockchain])
      .map((meta) => meta?.contract ?? null)
      .filter((contract): contract is string => typeof contract === "string")
  }

  public static fromMinorUnits(
    value: bigint | string | Numeric,
    { token, blockchain }: { token: Token; blockchain: Blockchain },
  ): Numeric {
    const decimals = this.getDecimals(token, blockchain)
    const raw = typeof value === "bigint" ? value.toString() : new Numeric(value).toFixed(0)
    const scale = new Numeric(10).pow(decimals)
    return new Numeric(raw).div(scale)
  }

  public static toMinorUnits(
    value: string | Numeric,
    { token, blockchain }: { token: Token; blockchain: Blockchain },
  ): bigint {
    const decimals = this.getDecimals(token, blockchain)
    const fixed = new Numeric(value).toFixed(decimals, Numeric.ROUND_DOWN)
    const negative = fixed.startsWith("-")
    const unsigned = negative ? fixed.slice(1) : fixed
    const [whole, frac = ""] = unsigned.split(".")
    const padded = frac.padEnd(decimals, "0").slice(0, decimals)
    const combined = `${whole}${padded}`.replace(/^0+(?=\d)/, "") || "0"
    const result = BigInt(combined)
    return negative ? -result : result
  }

  public static getIcon(token: Token): string {
    const file = token === Token.GRAM ? "ton" : token.toLowerCase()
    return `/images/${file}.png`
  }

  public static getExplorerTxUrl(txid: string, blockchain: Blockchain): string {
    switch (blockchain) {
      case Blockchain.Bitcoin:
        return `https://www.blockchain.com/explorer/transactions/btc/${txid}`
      case Blockchain.Litecoin:
        return `https://blockchair.com/litecoin/transaction/${txid}`
      case Blockchain.Dogecoin:
        return `https://blockchair.com/en/dogecoin/transaction/${txid}`
      case Blockchain.Tron:
        return `https://tronscan.org/#/transaction/${txid}`
      case Blockchain.Ethereum:
        return `https://etherscan.io/tx/${txid}`
      case Blockchain.Polygon:
        return `https://polygonscan.com/tx/${txid}`
      case Blockchain.BinanceSmartChain:
        return `https://bscscan.com/tx/${txid}`
      case Blockchain.Arbitrum:
        return `https://arbiscan.io/tx/${txid}`
      case Blockchain.Base:
        return `https://basescan.org/tx/${txid}`
      case Blockchain.Avalanche:
        return `https://avascan.info/blockchain/growth/tx/${txid}`
      case Blockchain.Optimism:
        return `https://optimistic.etherscan.io/tx/${txid}`
      case Blockchain.Solana:
        return `https://solscan.io/tx/${txid}`
      case Blockchain.TON:
        return `https://tonviewer.com/transaction/${txid}`
      case Blockchain.Ripple:
        return `https://xrpscan.com/tx/${txid}`
      case Blockchain.Monero:
        return `https://xmrchain.net/tx/${txid}`
      default:
        throw new NeverError(blockchain)
    }
  }
}
