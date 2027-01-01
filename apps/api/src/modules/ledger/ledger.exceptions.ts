import { ErrorFactory } from "@share/errors"

export const LedgerExceptions = {
  EmptyTransaction: ErrorFactory.create("LedgerEmptyTransaction"),
  ZeroAmountEntry: ErrorFactory.create("LedgerZeroAmountEntry"),
  UnbalancedTransaction: ErrorFactory.create<{
    blockchain: string
    token: string
    sumMinor: string
  }>("LedgerUnbalancedTransaction"),
  AccountNotFound: ErrorFactory.create<{ accountIds: string[] }>("LedgerAccountNotFound"),
  AssetMismatch: ErrorFactory.create<{
    accountId: string
    expected: string
    actual: string
  }>("LedgerAssetMismatch"),
  InsufficientBalance: ErrorFactory.create<{
    accountId: string
    code: string
    availableMinor: string
    deltaMinor: string
  }>("LedgerInsufficientBalance"),
  IdempotencyConflict: ErrorFactory.create<{
    idempotencyKey: string
    existingType: string
    requestedType: string
  }>("LedgerIdempotencyConflict"),
  TransactionNotFound: ErrorFactory.create<{ txId: string }>("LedgerTransactionNotFound"),
  AlreadyReversed: ErrorFactory.create<{ originalTxId: string; reversalTxId: string }>("LedgerAlreadyReversed"),
  InvalidFeeSettlement: ErrorFactory.create<{
    estimatedFeeMinor: string
    actualFeeMinor: string
  }>("LedgerInvalidFeeSettlement"),
}
