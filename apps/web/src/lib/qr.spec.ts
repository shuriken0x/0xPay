import { Blockchain, Token } from "@share"
import { describe, expect, it } from "vitest"
import { buildPaymentUri, encodeQrMatrix } from "./qr"

describe("QR Code Encoder & Payment URI Builder", () => {
  it("encodes short payloads into a valid Version 1 (21x21) QR matrix with finder patterns and dark module", () => {
    const qr = encodeQrMatrix("0xPay")
    expect(qr.version).toBe(1)
    expect(qr.size).toBe(21)
    expect(qr.modules).toHaveLength(21)

    // Top-left 7x7 finder outer ring and 3x3 center
    expect(qr.modules[0][0]).toBe(true)
    expect(qr.modules[0][6]).toBe(true)
    expect(qr.modules[6][0]).toBe(true)
    expect(qr.modules[1][1]).toBe(false)
    expect(qr.modules[3][3]).toBe(true)

    // Fixed dark module at (4 * version + 9, 8)
    expect(qr.modules[4 * qr.version + 9][8]).toBe(true)
  })

  it("scales automatically to higher QR versions for long payment URIs", () => {
    const ethAddress = "0x71C7656EC7ab88b098defB751B7401B5f6d8976F"
    const v3 = encodeQrMatrix(ethAddress)
    expect(v3.version).toBe(3)
    expect(v3.size).toBe(29)

    const longPayload = `ton://transfer/UQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAJKZ?text=${"memo-".repeat(25)}`
    const high = encodeQrMatrix(longPayload)
    expect(high.version).toBeGreaterThanOrEqual(7)
    expect(high.size).toBe(high.version * 4 + 17)
    expect(high.modules[high.size - 8][8]).toBe(true)
  })

  it("builds chain-appropriate payment URIs", () => {
    expect(
      buildPaymentUri({
        blockchain: Blockchain.Bitcoin,
        token: Token.BTC,
        address: "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh",
        amount: "0.0025",
      }),
    ).toBe("bitcoin:bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh?amount=0.0025")

    expect(
      buildPaymentUri({
        blockchain: Blockchain.TON,
        token: Token.GRAM,
        address: "EQD4FPq-PRDieyQKkizFTRtSDyucUIqrj0v_zXJmqaDp6_0t",
        amount: "10",
        memo: "inv-42",
      }),
    ).toBe("ton://transfer/EQD4FPq-PRDieyQKkizFTRtSDyucUIqrj0v_zXJmqaDp6_0t?text=inv-42")

    expect(
      buildPaymentUri({
        blockchain: Blockchain.Ethereum,
        token: Token.USDT,
        address: "0x71C7656EC7ab88b098defB751B7401B5f6d8976F",
        amount: "50",
      }),
    ).toBe("0x71C7656EC7ab88b098defB751B7401B5f6d8976F")
  })
})
