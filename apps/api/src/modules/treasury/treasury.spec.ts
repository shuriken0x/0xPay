import { Blockchain, Token } from "@share"
import { Numeric } from "@share/numeric"
import { describe, expect, it } from "vitest"
import { calculateWalletTopUpAmount } from "./energy-funding.service"
import { evaluateForwardingEligibility } from "./forwarding.service"

describe("Treasury pure rules (EnergyFunding delta top-up & Forwarding thresholds)", () => {
  it("computes exact missing native gas delta and skips already-funded wallets", () => {
    expect(
      calculateWalletTopUpAmount({
        targetNativeGasMinor: 1_000_000n,
        currentNativeBalanceMinor: 0n,
      }),
    ).toBe(1_000_000n)

    expect(
      calculateWalletTopUpAmount({
        targetNativeGasMinor: 1_000_000n,
        currentNativeBalanceMinor: 350_000n,
      }),
    ).toBe(650_000n)

    expect(
      calculateWalletTopUpAmount({
        targetNativeGasMinor: 1_000_000n,
        currentNativeBalanceMinor: 1_000_000n,
      }),
    ).toBe(0n)

    expect(
      calculateWalletTopUpAmount({
        targetNativeGasMinor: 1_000_000n,
        currentNativeBalanceMinor: 2_500_000n,
      }),
    ).toBe(0n)
  })

  it("enforces both minTotalBalanceInUsd and minWalletBalanceInUsd simultaneously (matching 0xPay-docs)", () => {
    // 2 wallets with $2, 8 wallets with $10 -> total $84 >= $50, only the 8 wallets >= $5 are eligible
    const wallets = [
      { walletId: 1n, balanceMinor: 2_000_000n },
      { walletId: 2n, balanceMinor: 2_000_000n },
      ...Array.from({ length: 8 }, (_, idx) => ({ walletId: BigInt(idx + 3), balanceMinor: 10_000_000n })),
    ]

    const triggered = evaluateForwardingEligibility({
      wallets,
      blockchain: Blockchain.Ethereum,
      token: Token.USDT,
      usdPricePerToken: new Numeric("1"),
      minWalletBalanceInUsd: "5",
      minTotalBalanceInUsd: "50",
    })
    expect(triggered.triggered).toBe(true)
    expect(triggered.totalBalanceUsd.toFixed(2)).toBe("84.00")
    expect(triggered.eligibleWalletIds).toEqual([3n, 4n, 5n, 6n, 7n, 8n, 9n, 10n])

    // If total threshold is not met ($100), forwarding does NOT run even though 8 wallets exceed $5
    const skipped = evaluateForwardingEligibility({
      wallets,
      blockchain: Blockchain.Ethereum,
      token: Token.USDT,
      usdPricePerToken: new Numeric("1"),
      minWalletBalanceInUsd: "5",
      minTotalBalanceInUsd: "100",
    })
    expect(skipped.triggered).toBe(false)
    expect(skipped.eligibleWalletIds).toEqual([])
  })
})
