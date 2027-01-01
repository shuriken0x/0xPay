import { Blockchain, RequiredConfirmations, Token } from "@share"
import crypto from "node:crypto"
import { ECDSA, isValidAddress, type Payment, Wallet } from "xrpl"
import {
  BroadcastRejectedError,
  type BuiltTransfer,
  type ChainAdapter,
  type ChainCapabilities,
  type DeriveAddressInput,
  type DerivedAddress,
  type FeeEstimate,
  type ObservedDeposit,
  type SignedTransferRequest,
  type TxConfirmationStatus,
  type WatchSet,
} from "../chain-adapter.interface"

const DEFAULT_XRP_FEE_DROPS = 12n
const XRPL_BASE_ACCOUNT_RESERVE_DROPS = 1_000_000n // 1 XRP base account reserve (cannot be swept below)
const ACCEPTED_XRPL_SUBMIT_RESULTS = new Set(["tesSUCCESS", "terQUEUED", "terPRE_SEQ", "tefALREADY"])

export interface RippleAdapterOptions {
  readonly rpcUrl: string
  readonly requiredConfirmations?: number
}

interface XrplRpcResult<T> {
  result?: T & { status?: string; error?: string; error_message?: string }
}

interface XrplLedgerTx {
  hash: string
  TransactionType: string
  Account?: string
  Destination?: string
  DestinationTag?: number
  Amount?: string | Record<string, unknown>
  Fee?: string
  metaData?: {
    TransactionResult?: string
    delivered_amount?: string | Record<string, unknown>
  }
}

export class RippleAdapter implements ChainAdapter {
  readonly family = "ripple" as const
  readonly blockchain = Blockchain.Ripple
  readonly capabilities: ChainCapabilities = {
    supportsTokens: false,
    requiresMemo: true,
    requiresEnergyFunding: false,
    feeAccounting: "exact",
    minAccountReserveMinor: XRPL_BASE_ACCOUNT_RESERVE_DROPS,
  }

  private readonly rpcUrl: string
  private readonly requiredConfirmations: number

  constructor(options: RippleAdapterOptions) {
    this.rpcUrl = options.rpcUrl
    this.requiredConfirmations = options.requiredConfirmations ?? RequiredConfirmations[Blockchain.Ripple]
  }

  deriveAddress(input: DeriveAddressInput): Promise<DerivedAddress> {
    const wallet = this.deriveWallet(input.seedHex, input.derivationIndex)
    return Promise.resolve({
      address: wallet.classicAddress,
      derivationPath: `m/44'/144'/0'/0/${input.derivationIndex}`,
      memo: input.memo ?? null,
    })
  }

  validateAddress(address: string): boolean {
    return isValidAddress(address)
  }

  async getHeight(): Promise<number> {
    const result = await this.rpcCall<{ ledger_index: number }>("ledger_closed", {})
    return result.ledger_index
  }

  async scanRange(fromHeight: number, toHeight: number, watchSet: WatchSet): Promise<ObservedDeposit[]> {
    if (toHeight < fromHeight || watchSet.addresses.size === 0) {
      return []
    }

    const deposits: ObservedDeposit[] = []

    for (let ledgerIndex = fromHeight; ledgerIndex <= toHeight; ledgerIndex++) {
      const response = await this.rpcCall<{ ledger?: { transactions?: XrplLedgerTx[] } }>("ledger", {
        ledger_index: ledgerIndex,
        transactions: true,
        expand: true,
      })

      const txs = response.ledger?.transactions ?? []
      for (let idx = 0; idx < txs.length; idx++) {
        const tx = txs[idx]
        if (tx.TransactionType !== "Payment") continue
        if (tx.metaData?.TransactionResult !== "tesSUCCESS") continue
        if (!tx.Destination || !watchSet.addresses.has(tx.Destination)) continue

        // Security invariant: always use metaData.delivered_amount (never tx.Amount) to prevent
        // XRPL Partial Payment attacks, and only accept native XRP drop strings (reject IOU objects).
        const delivered = tx.metaData.delivered_amount
        if (typeof delivered !== "string" || !/^\d+$/.test(delivered)) continue

        const amountMinor = BigInt(delivered)
        if (amountMinor <= 0n) continue

        const memo = tx.DestinationTag !== undefined ? String(tx.DestinationTag) : null
        if (watchSet.memos && watchSet.memos.size > 0 && (!memo || !watchSet.memos.has(memo))) {
          continue
        }

        deposits.push({
          blockchain: Blockchain.Ripple,
          txid: tx.hash,
          transferIndex: idx,
          token: Token.XRP,
          contract: null,
          from: tx.Account ?? null,
          to: tx.Destination,
          memo,
          amountMinor,
          blockNumber: ledgerIndex,
        })
      }
    }

    return deposits
  }

  async checkTransaction(txid: string, meta?: unknown): Promise<TxConfirmationStatus> {
    let result: {
      validated?: boolean
      ledger_index?: number
      Fee?: string
      meta?: { TransactionResult?: string }
    }
    try {
      result = await this.rpcCall("tx", { transaction: txid, binary: false })
    } catch {
      const lastLedgerSequence =
        typeof meta === "object" &&
        meta !== null &&
        "lastLedgerSequence" in meta &&
        typeof meta.lastLedgerSequence === "number"
          ? meta.lastLedgerSequence
          : null

      if (lastLedgerSequence !== null) {
        try {
          const tip = await this.getHeight()
          if (tip > lastLedgerSequence) {
            return {
              state: "failed",
              reason: `XRPL tx expired after LastLedgerSequence ${lastLedgerSequence} (current: ${tip})`,
            }
          }
        } catch {
          // Transient RPC issue fetching tip; leave as not_found
        }
      }
      return { state: "not_found" }
    }

    if (!result.validated || result.ledger_index === undefined) {
      return { state: "pending", confirmations: 0, blockNumber: result.ledger_index ?? null }
    }

    if (result.meta?.TransactionResult && result.meta.TransactionResult !== "tesSUCCESS") {
      return { state: "failed", reason: `XRPL tx failed: ${result.meta.TransactionResult}` }
    }

    const tip = await this.getHeight()
    const confirmations = Math.max(1, tip - result.ledger_index + 1)
    if (confirmations >= this.requiredConfirmations) {
      return {
        state: "confirmed",
        confirmations,
        blockNumber: result.ledger_index,
        actualFeeMinor: result.Fee ? BigInt(result.Fee) : DEFAULT_XRP_FEE_DROPS,
      }
    }

    return {
      state: "pending",
      confirmations,
      blockNumber: result.ledger_index,
    }
  }

  async estimateFee(): Promise<FeeEstimate> {
    try {
      const feeInfo = await this.rpcCall<{ drops?: { open_ledger_fee?: string } }>("fee", {})
      const drops = feeInfo.drops?.open_ledger_fee ? BigInt(feeInfo.drops.open_ledger_fee) : DEFAULT_XRP_FEE_DROPS
      return { feeMinor: drops, feeToken: Token.XRP }
    } catch {
      return { feeMinor: DEFAULT_XRP_FEE_DROPS, feeToken: Token.XRP }
    }
  }

  async buildAndSignTransfer(request: SignedTransferRequest): Promise<BuiltTransfer> {
    if (request.token !== Token.XRP) {
      throw new Error(`Unsupported XRPL token transfer for ${request.token}`)
    }

    let destinationTag: number | undefined
    if (request.memo !== undefined && request.memo !== null && request.memo !== "") {
      if (!/^\d+$/.test(request.memo)) {
        throw new Error(`Invalid XRPL DestinationTag memo: "${request.memo}"`)
      }
      const parsedTag = Number(request.memo)
      if (!Number.isInteger(parsedTag) || parsedTag < 0 || parsedTag > 0xffffffff) {
        throw new Error(`XRPL DestinationTag out of uint32 range: "${request.memo}"`)
      }
      destinationTag = parsedTag
    }

    const wallet = this.deriveWallet(request.seedHex, request.derivationIndex)
    const [accountInfo, feeEstimate, tip] = await Promise.all([
      this.rpcCall<{ account_data: { Sequence: number } }>("account_info", {
        account: wallet.classicAddress,
        ledger_index: "current",
      }),
      this.estimateFee(),
      this.getHeight(),
    ])

    const lastLedgerSequence = tip + 20
    const payment: Payment = {
      TransactionType: "Payment",
      Account: wallet.classicAddress,
      Destination: request.to,
      Amount: request.amountMinor.toString(),
      Fee: feeEstimate.feeMinor.toString(),
      Sequence: accountInfo.account_data.Sequence,
      LastLedgerSequence: lastLedgerSequence,
      ...(destinationTag !== undefined ? { DestinationTag: destinationTag } : {}),
    }

    const signed = wallet.sign(payment)
    return {
      txid: signed.hash,
      rawTx: signed.tx_blob,
      feeMinor: feeEstimate.feeMinor,
      meta: { lastLedgerSequence },
    }
  }

  async broadcast(rawTx: string): Promise<{ readonly txid: string }> {
    const result = await this.rpcCall<{
      engine_result?: string
      engine_result_message?: string
      tx_json?: { hash?: string }
    }>("submit", {
      tx_blob: rawTx,
    })

    const engineResult = result.engine_result ?? "unknown"
    if (!ACCEPTED_XRPL_SUBMIT_RESULTS.has(engineResult)) {
      throw new BroadcastRejectedError(
        `XRPL submit rejected (${engineResult}): ${result.engine_result_message ?? "unknown"}`,
        engineResult,
      )
    }

    if (!result.tx_json?.hash) {
      throw new Error(`XRPL submit returned ${engineResult} without tx_json.hash`)
    }
    return { txid: result.tx_json.hash }
  }

  async getBalance(address: string): Promise<bigint> {
    try {
      const info = await this.rpcCall<{ account_data?: { Balance?: string } }>("account_info", {
        account: address,
        ledger_index: "validated",
      })
      return info.account_data?.Balance ? BigInt(info.account_data.Balance) : 0n
    } catch {
      return 0n
    }
  }

  private deriveWallet(seedHex: string, derivationIndex: number): Wallet {
    const entropy = crypto
      .createHmac("sha512", Buffer.from(seedHex, "hex"))
      .update(`ripple:${derivationIndex}`)
      .digest()
      .subarray(0, 16)
    return Wallet.fromEntropy(Uint8Array.from(entropy), { algorithm: ECDSA.secp256k1 })
  }

  private async rpcCall<T>(method: string, params: Record<string, unknown>): Promise<T> {
    const response = await fetch(this.rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ method, params: [params] }),
      signal: AbortSignal.timeout(15_000),
    })

    if (!response.ok) {
      const text = await response.text().catch(() => "")
      throw new Error(`XRPL RPC HTTP ${response.status} (${method}): ${text.slice(0, 200)}`)
    }

    const body = (await response.json()) as XrplRpcResult<T>
    if (!body.result || body.result.status === "error" || body.result.error) {
      throw new Error(`XRPL RPC error (${method}): ${body.result?.error_message ?? body.result?.error ?? "unknown"}`)
    }
    return body.result
  }
}
