import { describe, expect, it } from "vitest"
import { Blockchain } from "./blockchain.enum"
import { Numeric } from "./numeric"
import { Token } from "./token.enum"
import { TokenService } from "./token.service"

describe("TokenService", () => {
  it("converts between decimal strings and bigint minor units without precision loss", () => {
    const ethWei = TokenService.toMinorUnits("1.234567890123456789", {
      token: Token.ETH,
      blockchain: Blockchain.Ethereum,
    })
    expect(ethWei).toBe(1_234_567_890_123_456_789n)
    expect(TokenService.fromMinorUnits(ethWei, { token: Token.ETH, blockchain: Blockchain.Ethereum }).toFixed(18)).toBe(
      "1.234567890123456789",
    )

    const usdtMinor = TokenService.toMinorUnits("500.53858", {
      token: Token.USDT,
      blockchain: Blockchain.Ethereum,
    })
    expect(usdtMinor).toBe(500_538_580n)
    expect(
      TokenService.fromMinorUnits(usdtMinor, { token: Token.USDT, blockchain: Blockchain.Ethereum }).toFixed(6),
    ).toBe("500.538580")

    const btcSat = TokenService.toMinorUnits(new Numeric("0.00000001"), {
      token: Token.BTC,
      blockchain: Blockchain.Bitcoin,
    })
    expect(btcSat).toBe(1n)
  })

  it("identifies native tokens and validates pairs", () => {
    expect(TokenService.getNativeToken(Blockchain.Solana)).toBe(Token.SOL)
    expect(TokenService.isNativeToken(Token.SOL, Blockchain.Solana)).toBe(true)
    expect(TokenService.isNativeToken(Token.USDT, Blockchain.Solana)).toBe(false)
    expect(TokenService.isValidTokenAndBlockchainPair({ token: Token.USDT, blockchain: Blockchain.Tron })).toBe(true)
    expect(TokenService.isValidTokenAndBlockchainPair({ token: Token.BTC, blockchain: Blockchain.Ethereum })).toBe(
      false,
    )
  })
})
