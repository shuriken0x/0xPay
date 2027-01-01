import type { Blockchain, ChainFamily, Token } from "@share"

export type FeeAccountingMode = "exact" | "conservative_buffer"

export interface ChainCapabilities {
  readonly supportsTokens: boolean
  readonly requiresMemo: boolean
  readonly requiresEnergyFunding: boolean
  readonly feeAccounting: FeeAccountingMode
  /** Minimum native balance (in minor units) that must remain on an account (e.g. 1 XRP on XRPL). */
  readonly minAccountReserveMinor?: bigint
}

export interface DeriveAddressInput {
  readonly seedHex: string
  readonly derivationIndex: number
  readonly memo?: string | null
}

export interface DerivedAddress {
  readonly address: string
  readonly derivationPath: string
  readonly memo?: string | null
}

export interface WatchSet {
  readonly addresses: ReadonlySet<string>
  readonly memos?: ReadonlySet<string>
}

export interface ObservedDeposit {
  readonly blockchain: Blockchain
  readonly txid: string
  readonly transferIndex: number
  readonly token: Token
  readonly contract: string | null
  readonly from: string | null
  readonly to: string
  readonly memo: string | null
  readonly amountMinor: bigint
  readonly blockNumber: number
  readonly utxoData?: ReadonlyArray<Record<string, unknown>>
}

export type TxConfirmationStatus =
  | { readonly state: "pending"; readonly confirmations: number; readonly blockNumber: number | null }
  | {
      readonly state: "confirmed"
      readonly confirmations: number
      readonly blockNumber: number
      readonly actualFeeMinor?: bigint
    }
  | { readonly state: "not_found" }
  | { readonly state: "failed"; readonly reason: string }

export interface TransferRequest {
  readonly from: string
  readonly to: string
  readonly token: Token
  readonly amountMinor: bigint
  readonly memo?: string | null
  readonly utxos?: ReadonlyArray<Record<string, unknown>>
}

export interface SignedTransferRequest extends TransferRequest {
  readonly seedHex: string
  readonly derivationIndex: number
  readonly maxFeeMinor?: bigint
}

export interface FeeEstimate {
  readonly feeMinor: bigint
  readonly feeToken: Token
}

export interface BuiltTransfer {
  readonly txid: string
  readonly rawTx: string
  readonly feeMinor: bigint
  /**
   * Optional adapter-specific metadata persisted alongside `tx` and passed back into
   * `checkTransaction(txid, meta)` (e.g. sender address for TON, `lastValidBlockHeight`
   * for Solana, `lastLedgerSequence` for XRPL, `spentUtxos` for UTXO chains).
   */
  readonly meta?: Record<string, unknown>
}

/**
 * Thrown by `ChainAdapter.broadcast` when the blockchain node definitively rejected the
 * signed transaction (invalid signature, insufficient funds, bad UTXO inputs, XRPL `tem*`/`tef*`/`tel*`/`tec*`,
 * etc.) so orchestrators know the transaction will NOT land on-chain and may safely release reservations.
 *
 * Ambiguous errors (network timeouts, socket hangups, HTTP 5xx) must NOT throw this error so
 * orchestrators recover by checking on-chain state / retrying idempotently instead of releasing funds early.
 */
export class BroadcastRejectedError extends Error {
  readonly code?: string | number

  constructor(message: string, code?: string | number) {
    super(message)
    this.name = "BroadcastRejectedError"
    this.code = code
  }
}

/**
 * Pure blockchain integration contract implemented per chain family
 * (EVM, UTXO, Solana, TRON, TON, Ripple, Monero).
 * Adapters stay isolated from NestJS and database persistence.
 */
export interface ChainAdapter {
  readonly family: ChainFamily
  readonly blockchain: Blockchain
  readonly capabilities: ChainCapabilities

  deriveAddress(input: DeriveAddressInput): Promise<DerivedAddress>
  validateAddress(address: string): boolean
  getHeight(): Promise<number>
  scanRange(fromHeight: number, toHeight: number, watchSet: WatchSet): Promise<ObservedDeposit[]>
  checkTransaction(txid: string, meta?: unknown): Promise<TxConfirmationStatus>
  estimateFee(request: TransferRequest): Promise<FeeEstimate>
  buildAndSignTransfer(request: SignedTransferRequest): Promise<BuiltTransfer>
  broadcast(rawTx: string): Promise<{ readonly txid: string }>
  getBalance(address: string, token: Token): Promise<bigint>
}
