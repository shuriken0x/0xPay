import type { Blockchain, NativeToken, Token } from "@share"
import { LedgerAccountKind } from "@share/entities"
import { NeverError } from "@share/errors"

export class LedgerAccountCode {
  static external(blockchain: Blockchain, token: Token): string {
    return `external:onchain:${blockchain}:${token}`
  }

  static walletDeposit(walletId: bigint, blockchain: Blockchain, token: Token): string {
    return `wallet:deposit:${walletId.toString()}:${blockchain}:${token}`
  }

  static walletGas(userId: bigint, blockchain: Blockchain, nativeToken: NativeToken): string {
    return `wallet:gas:${userId.toString()}:${blockchain}:${nativeToken}`
  }

  static clearingEnergy(blockchain: Blockchain, nativeToken: NativeToken): string {
    return `clearing:energy:${blockchain}:${nativeToken}`
  }

  static clearingSweep(blockchain: Blockchain, token: Token): string {
    return `clearing:sweep:${blockchain}:${token}`
  }

  static expenseNetworkFee(blockchain: Blockchain, nativeToken: NativeToken): string {
    return `expense:network_fee:${blockchain}:${nativeToken}`
  }

  static isNegativeAllowed(kind: LedgerAccountKind): boolean {
    switch (kind) {
      case LedgerAccountKind.External:
      case LedgerAccountKind.ExpenseNetworkFee:
        return true
      case LedgerAccountKind.WalletDeposit:
      case LedgerAccountKind.WalletGas:
      case LedgerAccountKind.ClearingEnergy:
      case LedgerAccountKind.ClearingSweep:
        return false
      default:
        throw new NeverError(kind)
    }
  }
}
