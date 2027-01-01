import { Blockchain, Token } from "@share"
import { LedgerAccountKind } from "@share/entities"
import { describe, expect, it } from "vitest"
import { LedgerAccountCode } from "./ledger-account-code"
import { LedgerExceptions } from "./ledger.exceptions"
import { assertBalancedEntries } from "./ledger.service"

describe("Ledger pure invariants", () => {
  it("accepts balanced single-asset and multi-asset entries", () => {
    expect(() =>
      assertBalancedEntries([
        { accountId: "a", blockchain: Blockchain.Ethereum, token: Token.ETH, amountMinor: -1000n },
        { accountId: "b", blockchain: Blockchain.Ethereum, token: Token.ETH, amountMinor: 1000n },
      ]),
    ).not.toThrow()

    expect(() =>
      assertBalancedEntries([
        { accountId: "a", blockchain: Blockchain.Ethereum, token: Token.USDT, amountMinor: -500_000_000n },
        { accountId: "b", blockchain: Blockchain.Ethereum, token: Token.USDT, amountMinor: 500_000_000n },
        { accountId: "c", blockchain: Blockchain.Ethereum, token: Token.ETH, amountMinor: -21_000_000_000_000n },
        { accountId: "d", blockchain: Blockchain.Ethereum, token: Token.ETH, amountMinor: 15_000_000_000_000n },
        { accountId: "e", blockchain: Blockchain.Ethereum, token: Token.ETH, amountMinor: 6_000_000_000_000n },
      ]),
    ).not.toThrow()
  })

  it("rejects empty, zero-amount, and unbalanced transactions", () => {
    expect(() => assertBalancedEntries([])).toThrow(LedgerExceptions.EmptyTransaction)
    expect(() =>
      assertBalancedEntries([{ accountId: "a", blockchain: Blockchain.Bitcoin, token: Token.BTC, amountMinor: 100n }]),
    ).toThrow(LedgerExceptions.EmptyTransaction)

    expect(() =>
      assertBalancedEntries([
        { accountId: "a", blockchain: Blockchain.Bitcoin, token: Token.BTC, amountMinor: 0n },
        { accountId: "b", blockchain: Blockchain.Bitcoin, token: Token.BTC, amountMinor: 0n },
      ]),
    ).toThrow(LedgerExceptions.ZeroAmountEntry)

    expect(() =>
      assertBalancedEntries([
        { accountId: "a", blockchain: Blockchain.Ethereum, token: Token.ETH, amountMinor: -100n },
        { accountId: "b", blockchain: Blockchain.Ethereum, token: Token.ETH, amountMinor: 99n },
      ]),
    ).toThrow(LedgerExceptions.UnbalancedTransaction)
  })

  it("formats canonical account codes and enforces negative balance policy", () => {
    expect(LedgerAccountCode.external(Blockchain.Solana, Token.SOL)).toBe("external:onchain:solana:SOL")
    expect(LedgerAccountCode.walletDeposit(42n, Blockchain.Ethereum, Token.USDT)).toBe(
      "wallet:deposit:42:ethereum:USDT",
    )
    expect(LedgerAccountCode.clearingSweep(Blockchain.Tron, Token.USDT)).toBe("clearing:sweep:tron:USDT")
    expect(LedgerAccountCode.expenseNetworkFee(Blockchain.Bitcoin, Token.BTC)).toBe("expense:network_fee:bitcoin:BTC")

    expect(LedgerAccountCode.isNegativeAllowed(LedgerAccountKind.External)).toBe(true)
    expect(LedgerAccountCode.isNegativeAllowed(LedgerAccountKind.ExpenseNetworkFee)).toBe(true)
    expect(LedgerAccountCode.isNegativeAllowed(LedgerAccountKind.WalletDeposit)).toBe(false)
    expect(LedgerAccountCode.isNegativeAllowed(LedgerAccountKind.WalletGas)).toBe(false)
    expect(LedgerAccountCode.isNegativeAllowed(LedgerAccountKind.ClearingSweep)).toBe(false)
  })
})
