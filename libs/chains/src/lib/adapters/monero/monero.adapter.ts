import { Blockchain, RequiredConfirmations, Token } from "@share"
import type {
  BuiltTransfer,
  ChainAdapter,
  ChainCapabilities,
  DeriveAddressInput,
  DerivedAddress,
  FeeEstimate,
  ObservedDeposit,
  SignedTransferRequest,
  TxConfirmationStatus,
  WatchSet,
} from "../../chain-adapter.interface"
import { MoneroRpcClient } from "./monero-rpc.client"
import { isValidMoneroAddress, type MoneroNetworkVariant } from "./monero.address"

const CONSERVATIVE_XMR_FEE_PICONERO = 50_000_000n // 0.00005 XMR conservative buffer

export interface MoneroAdapterOptions {
  readonly walletRpcUrl: string
  readonly accountIndex?: number
  readonly networkVariant?: MoneroNetworkVariant
  readonly requiredConfirmations?: number
}

export class MoneroAdapter implements ChainAdapter {
  readonly family = "monero" as const
  readonly blockchain = Blockchain.Monero
  readonly capabilities: ChainCapabilities = {
    supportsTokens: false,
    requiresMemo: false,
    requiresEnergyFunding: false,
    feeAccounting: "conservative_buffer",
  }

  private readonly rpc: MoneroRpcClient
  private readonly accountIndex: number
  private readonly networkVariant: MoneroNetworkVariant
  private readonly requiredConfirmations: number

  constructor(options: MoneroAdapterOptions) {
    this.rpc = new MoneroRpcClient({ walletRpcUrl: options.walletRpcUrl })
    this.accountIndex = options.accountIndex ?? 0
    this.networkVariant = options.networkVariant ?? "mainnet"
    this.requiredConfirmations = options.requiredConfirmations ?? RequiredConfirmations[Blockchain.Monero]
  }

  async deriveAddress(input: DeriveAddressInput): Promise<DerivedAddress> {
    const label = `0xpay:${input.derivationIndex}`
    let address: string
    let minorIndex = input.derivationIndex

    try {
      address = await this.rpc.getAddressByIndex(this.accountIndex, input.derivationIndex)
    } catch {
      const created = await this.rpc.createSubaddress(this.accountIndex, label)
      address = created.address
      minorIndex = created.addressIndex
    }

    return {
      address,
      derivationPath: `monero:${this.accountIndex}/${minorIndex}`,
      memo: null,
    }
  }

  validateAddress(address: string): boolean {
    return isValidMoneroAddress(address, this.networkVariant)
  }

  async getHeight(): Promise<number> {
    return this.rpc.getHeight()
  }

  async scanRange(fromHeight: number, toHeight: number, watchSet: WatchSet): Promise<ObservedDeposit[]> {
    if (toHeight < fromHeight || watchSet.addresses.size === 0) {
      return []
    }

    const transfers = await this.rpc.getIncomingTransfers(fromHeight, toHeight)
    const deposits: ObservedDeposit[] = []

    for (let idx = 0; idx < transfers.length; idx++) {
      const transfer = transfers[idx]
      if (transfer.type !== "in") continue
      if (transfer.height < fromHeight || transfer.height > toHeight) continue
      if (!watchSet.addresses.has(transfer.address)) continue

      const amountMinor = BigInt(String(transfer.amount))
      if (amountMinor <= 0n) continue

      deposits.push({
        blockchain: Blockchain.Monero,
        txid: transfer.txid,
        transferIndex: transfer.subaddr_index?.minor ?? idx,
        token: Token.XMR,
        contract: null,
        from: null,
        to: transfer.address,
        memo: null,
        amountMinor,
        blockNumber: transfer.height,
      })
    }

    return deposits
  }

  async checkTransaction(txid: string): Promise<TxConfirmationStatus> {
    const transfer = await this.rpc.getTransferByTxid(txid)
    if (!transfer) {
      return { state: "not_found" }
    }
    if (transfer.type === "failed") {
      return { state: "failed", reason: "Monero transaction failed" }
    }

    const confirmations = transfer.confirmations ?? 0
    if (confirmations >= this.requiredConfirmations) {
      return {
        state: "confirmed",
        confirmations,
        blockNumber: transfer.height,
        actualFeeMinor: transfer.fee !== undefined ? BigInt(String(transfer.fee)) : undefined,
      }
    }

    return {
      state: "pending",
      confirmations,
      blockNumber: transfer.height || null,
    }
  }

  estimateFee(): Promise<FeeEstimate> {
    return Promise.resolve({
      feeMinor: CONSERVATIVE_XMR_FEE_PICONERO,
      feeToken: Token.XMR,
    })
  }

  async buildAndSignTransfer(request: SignedTransferRequest): Promise<BuiltTransfer> {
    if (request.token !== Token.XMR) {
      throw new Error(`Unsupported Monero token transfer for ${request.token}`)
    }
    return this.rpc.createSignedTransfer({
      accountIndex: this.accountIndex,
      subaddrIndices: [request.derivationIndex],
      destination: request.to,
      amountMinor: request.amountMinor,
    })
  }

  async broadcast(rawTx: string): Promise<{ readonly txid: string }> {
    return this.rpc.relayTx(rawTx)
  }

  async getBalance(): Promise<bigint> {
    const { unlocked } = await this.rpc.getBalance(this.accountIndex)
    return unlocked
  }
}
