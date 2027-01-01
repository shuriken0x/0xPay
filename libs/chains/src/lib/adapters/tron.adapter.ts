import { Blockchain, RequiredConfirmations, Token, TokenService } from "@share"
import { HDNodeWallet } from "ethers"
import { TronWeb, utils as tronUtils } from "tronweb"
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
  type TransferRequest,
  type TxConfirmationStatus,
  type WatchSet,
} from "../chain-adapter.interface"

const TRC20_TRANSFER_SELECTOR = "a9059cbb"
const TRC20_TRANSFER_TOPIC = "ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"
const DEFAULT_TRX_TRANSFER_FEE_SUN = 1_100_000n // ~1.1 TRX conservative bandwidth/activation buffer
const DEFAULT_TRC20_FEE_LIMIT_SUN = 65_000_000n // 65 TRX fee limit covering first-time USDT transfer during energy spikes

function decodeTronMessage(raw: unknown): string {
  if (typeof raw !== "string" || raw.length === 0) {
    return "unknown"
  }
  if (/^[0-9a-fA-F]+$/.test(raw) && raw.length % 2 === 0) {
    const decoded = Buffer.from(raw, "hex").toString("utf8")
    if (/^[\x20-\x7e\r\n\t]+$/.test(decoded)) {
      return decoded
    }
  }
  return raw
}

export interface TronAdapterOptions {
  readonly rpcUrl: string
  readonly requiredConfirmations?: number
  readonly tokenContracts?: Partial<Record<Token, string>>
}

interface RawTronBlock {
  block_header?: { raw_data?: { number?: number } }
  transactions?: Array<{
    txID: string
    ret?: Array<{ contractRet?: string }>
    raw_data?: {
      contract?: Array<{
        type?: string
        parameter?: {
          value?: {
            amount?: number
            owner_address?: string
            to_address?: string
            contract_address?: string
            data?: string
          }
        }
      }>
    }
  }>
}

interface RawTronTxInfo {
  id?: string
  blockNumber?: number
  fee?: number
  receipt?: { result?: string }
  log?: Array<{
    address?: string
    topics?: string[]
    data?: string
  }>
}

export class TronAdapter implements ChainAdapter {
  readonly family = "tron" as const
  readonly blockchain = Blockchain.Tron
  readonly capabilities: ChainCapabilities = {
    supportsTokens: true,
    requiresMemo: false,
    requiresEnergyFunding: true,
    feeAccounting: "conservative_buffer",
  }

  private readonly tronWeb: TronWeb
  private readonly requiredConfirmations: number
  private readonly contractToToken = new Map<string, Token>()
  private readonly tokenToContract = new Map<Token, string>()

  constructor(options: TronAdapterOptions) {
    this.tronWeb = new TronWeb({ fullHost: options.rpcUrl })
    this.requiredConfirmations = options.requiredConfirmations ?? RequiredConfirmations[Blockchain.Tron]

    const networkTokens = TokenService.networks[Blockchain.Tron]
    for (const [tokenKey, meta] of Object.entries(networkTokens)) {
      const token = tokenKey as Token
      const contract = options.tokenContracts?.[token] ?? meta?.contract ?? null
      if (contract) {
        this.contractToToken.set(contract, token)
        this.tokenToContract.set(token, contract)
      }
    }
    if (options.tokenContracts) {
      for (const [tokenKey, contract] of Object.entries(options.tokenContracts)) {
        if (!contract) continue
        const token = tokenKey as Token
        this.contractToToken.set(contract, token)
        this.tokenToContract.set(token, contract)
      }
    }
  }

  deriveAddress(input: DeriveAddressInput): Promise<DerivedAddress> {
    const derivationPath = `m/44'/195'/0'/0/${input.derivationIndex}`
    const node = HDNodeWallet.fromSeed(Uint8Array.from(Buffer.from(input.seedHex, "hex"))).derivePath(derivationPath)
    const privateKey = node.privateKey.slice(2)
    const address = tronUtils.address.fromPrivateKey(privateKey)
    if (!address) {
      throw new Error(`Failed to derive TRON address at ${derivationPath}`)
    }
    return Promise.resolve({ address, derivationPath, memo: null })
  }

  validateAddress(address: string): boolean {
    return TronWeb.isAddress(address)
  }

  async getHeight(): Promise<number> {
    const block = (await this.tronWeb.trx.getCurrentBlock()) as RawTronBlock
    return block.block_header?.raw_data?.number ?? 0
  }

  async scanRange(fromHeight: number, toHeight: number, watchSet: WatchSet): Promise<ObservedDeposit[]> {
    if (toHeight < fromHeight || watchSet.addresses.size === 0) {
      return []
    }

    const deposits: ObservedDeposit[] = []

    for (let height = fromHeight; height <= toHeight; height++) {
      const block = (await this.tronWeb.trx.getBlockByNumber(height)) as RawTronBlock
      let hasSmartContractCalls = false
      const calldataDeposits: ObservedDeposit[] = []

      for (const tx of block.transactions ?? []) {
        // Strictly require SUCCESS contractRet
        if (tx.ret?.[0]?.contractRet !== "SUCCESS") continue

        const contracts = tx.raw_data?.contract ?? []
        for (let idx = 0; idx < contracts.length; idx++) {
          const entry = contracts[idx]
          const value = entry.parameter?.value
          if (!value) continue

          if (entry.type === "TransferContract" && value.to_address && value.amount && value.amount > 0) {
            const toBase58 = this.hexToBase58(value.to_address)
            if (!toBase58 || !watchSet.addresses.has(toBase58)) continue

            deposits.push({
              blockchain: Blockchain.Tron,
              txid: tx.txID,
              transferIndex: idx,
              token: Token.TRX,
              contract: null,
              from: value.owner_address ? this.hexToBase58(value.owner_address) : null,
              to: toBase58,
              memo: null,
              amountMinor: BigInt(value.amount),
              blockNumber: height,
            })
          } else if (entry.type === "TriggerSmartContract") {
            hasSmartContractCalls = true
            if (!value.contract_address || !value.data) continue
            const contractBase58 = this.hexToBase58(value.contract_address)
            if (!contractBase58) continue
            const token = this.contractToToken.get(contractBase58)
            if (!token) continue

            const dataHex = value.data.toLowerCase()
            if (!dataHex.startsWith(TRC20_TRANSFER_SELECTOR) || dataHex.length < 8 + 64 + 64) continue

            const recipientHex = `41${dataHex.slice(8 + 24, 8 + 64)}`
            const recipientBase58 = this.hexToBase58(recipientHex)
            const amountMinor = BigInt(`0x${dataHex.slice(8 + 64, 8 + 128)}`)

            if (!recipientBase58 || amountMinor <= 0n || !watchSet.addresses.has(recipientBase58)) continue

            calldataDeposits.push({
              blockchain: Blockchain.Tron,
              txid: tx.txID,
              transferIndex: idx,
              token,
              contract: contractBase58,
              from: value.owner_address ? this.hexToBase58(value.owner_address) : null,
              to: recipientBase58,
              memo: null,
              amountMinor,
              blockNumber: height,
            })
          }
        }
      }

      // O(1) per block (never per tx): fetch block-wide event logs only if the block contains
      // smart-contract calls so multisig/router TRC-20 Transfer events are captured accurately.
      if (hasSmartContractCalls && this.contractToToken.size > 0) {
        const logDeposits = await this.scanBlockTrc20Logs(height, watchSet)
        if (logDeposits !== null) {
          deposits.push(...logDeposits)
        } else {
          deposits.push(...calldataDeposits)
        }
      }
    }

    return deposits
  }

  async checkTransaction(txid: string, meta?: unknown): Promise<TxConfirmationStatus> {
    const info = (await this.tronWeb.trx.getTransactionInfo(txid)) as RawTronTxInfo
    if (!info || !info.id || info.blockNumber === undefined) {
      const expiration =
        typeof meta === "object" && meta !== null && "expiration" in meta && typeof meta.expiration === "number"
          ? meta.expiration
          : null

      if (expiration !== null && Date.now() > expiration + 15_000) {
        return {
          state: "failed",
          reason: `TRON transaction expired before inclusion (expiration: ${expiration})`,
        }
      }
      return { state: "not_found" }
    }
    if (info.receipt?.result && info.receipt.result !== "SUCCESS") {
      return { state: "failed", reason: `TRON receipt failed: ${info.receipt.result}` }
    }

    const tip = await this.getHeight()
    const confirmations = Math.max(0, tip - info.blockNumber + 1)
    if (confirmations >= this.requiredConfirmations) {
      return {
        state: "confirmed",
        confirmations,
        blockNumber: info.blockNumber,
        actualFeeMinor: BigInt(info.fee ?? 0),
      }
    }

    return {
      state: "pending",
      confirmations,
      blockNumber: info.blockNumber,
    }
  }

  estimateFee(request: TransferRequest): Promise<FeeEstimate> {
    const feeMinor = request.token === Token.TRX ? DEFAULT_TRX_TRANSFER_FEE_SUN : DEFAULT_TRC20_FEE_LIMIT_SUN
    return Promise.resolve({ feeMinor, feeToken: Token.TRX })
  }

  async buildAndSignTransfer(request: SignedTransferRequest): Promise<BuiltTransfer> {
    const derivationPath = `m/44'/195'/0'/0/${request.derivationIndex}`
    const node = HDNodeWallet.fromSeed(Uint8Array.from(Buffer.from(request.seedHex, "hex"))).derivePath(derivationPath)
    const privateKey = node.privateKey.slice(2)
    const fromBase58 = tronUtils.address.fromPrivateKey(privateKey)
    if (!fromBase58) {
      throw new Error("Invalid TRON private key")
    }

    let unsignedTx: unknown
    let feeMinor: bigint

    if (request.token === Token.TRX) {
      if (request.amountMinor > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new Error(`TRX amount exceeds safe integer range: ${request.amountMinor}`)
      }
      unsignedTx = await this.tronWeb.transactionBuilder.sendTrx(request.to, Number(request.amountMinor), fromBase58)
      feeMinor = DEFAULT_TRX_TRANSFER_FEE_SUN
    } else {
      const contract = this.tokenToContract.get(request.token)
      if (!contract) {
        throw new Error(`No TRC-20 contract configured for ${request.token} on TRON`)
      }
      const effectiveFeeLimit =
        request.maxFeeMinor !== undefined &&
        request.maxFeeMinor > 0n &&
        request.maxFeeMinor < DEFAULT_TRC20_FEE_LIMIT_SUN
          ? request.maxFeeMinor
          : DEFAULT_TRC20_FEE_LIMIT_SUN
      const trigger = await this.tronWeb.transactionBuilder.triggerSmartContract(
        contract,
        "transfer(address,uint256)",
        { feeLimit: Number(effectiveFeeLimit) },
        [
          { type: "address", value: request.to },
          { type: "uint256", value: request.amountMinor.toString() },
        ],
        fromBase58,
      )
      if (!trigger?.result?.result || !trigger.transaction) {
        const reason = decodeTronMessage(trigger?.result?.message)
        throw new Error(`TRON triggerSmartContract failed for ${request.token}: ${reason}`)
      }
      unsignedTx = trigger.transaction
      feeMinor = effectiveFeeLimit
    }

    const signed = await this.tronWeb.trx.sign(unsignedTx as Parameters<TronWeb["trx"]["sign"]>[0], privateKey)
    if (typeof signed === "string") {
      throw new Error("Unexpected string return from tronWeb.trx.sign")
    }

    const expiration = typeof signed.raw_data?.expiration === "number" ? signed.raw_data.expiration : undefined

    return {
      txid: signed.txID,
      rawTx: JSON.stringify(signed),
      feeMinor,
      ...(expiration !== undefined ? { meta: { expiration } } : {}),
    }
  }

  async broadcast(rawTx: string): Promise<{ readonly txid: string }> {
    let parsed: Parameters<TronWeb["trx"]["sendRawTransaction"]>[0]
    try {
      parsed = JSON.parse(rawTx) as Parameters<TronWeb["trx"]["sendRawTransaction"]>[0]
    } catch (error) {
      throw new BroadcastRejectedError(`TRON broadcast rejected: invalid signed tx JSON (${String(error)})`)
    }

    const result = (await this.tronWeb.trx.sendRawTransaction(parsed)) as {
      result?: boolean
      txid?: string
      code?: string
      message?: string
    }

    if (result.result) {
      return { txid: result.txid ?? parsed.txID }
    }

    if (result.code === "DUP_TRANSACTION_ERROR") {
      return { txid: result.txid ?? parsed.txID }
    }

    const decoded = decodeTronMessage(result.message)
    throw new BroadcastRejectedError(`TRON broadcast rejected (${result.code ?? "UNKNOWN"}): ${decoded}`, result.code)
  }

  async getBalance(address: string, token: Token): Promise<bigint> {
    if (token === Token.TRX) {
      return BigInt(await this.tronWeb.trx.getBalance(address))
    }
    const contractAddr = this.tokenToContract.get(token)
    if (!contractAddr) {
      throw new Error(`No TRC-20 contract configured for ${token} on TRON`)
    }
    const result = await this.tronWeb.transactionBuilder.triggerConstantContract(
      contractAddr,
      "balanceOf(address)",
      {},
      [{ type: "address", value: address }],
      address,
    )
    const hexBalance = result.constant_result?.[0]
    return hexBalance ? BigInt(`0x${hexBalance}`) : 0n
  }

  private async scanBlockTrc20Logs(height: number, watchSet: WatchSet): Promise<ObservedDeposit[] | null> {
    const trxApi = this.tronWeb.trx as unknown as {
      getTransactionInfoByBlockNum?: (blockNum: number) => Promise<RawTronTxInfo[]>
    }
    if (typeof trxApi.getTransactionInfoByBlockNum !== "function") {
      return null
    }

    let infos: RawTronTxInfo[]
    try {
      infos = await trxApi.getTransactionInfoByBlockNum(height)
      if (!Array.isArray(infos)) {
        return null
      }
    } catch {
      return null
    }

    const deposits: ObservedDeposit[] = []
    for (const info of infos) {
      if (!info.id || !info.log || info.log.length === 0) continue
      if (info.receipt?.result && info.receipt.result !== "SUCCESS") continue

      for (let logIdx = 0; logIdx < info.log.length; logIdx++) {
        const entry = info.log[logIdx]
        if (!entry.address || !entry.topics || entry.topics.length < 3 || !entry.data) continue
        if (entry.topics[0].toLowerCase() !== TRC20_TRANSFER_TOPIC) continue

        const contractHex = entry.address.startsWith("41") ? entry.address : `41${entry.address}`
        const contractBase58 = this.hexToBase58(contractHex)
        if (!contractBase58) continue
        const token = this.contractToToken.get(contractBase58)
        if (!token) continue

        const fromBase58 = this.hexToBase58(`41${entry.topics[1].slice(-40)}`)
        const toBase58 = this.hexToBase58(`41${entry.topics[2].slice(-40)}`)
        if (!toBase58 || !watchSet.addresses.has(toBase58)) continue

        const amountMinor = BigInt(`0x${entry.data}`)
        if (amountMinor <= 0n) continue

        deposits.push({
          blockchain: Blockchain.Tron,
          txid: info.id,
          transferIndex: logIdx,
          token,
          contract: contractBase58,
          from: fromBase58,
          to: toBase58,
          memo: null,
          amountMinor,
          blockNumber: height,
        })
      }
    }

    return deposits
  }

  private hexToBase58(hexAddress: string): string | null {
    try {
      return this.tronWeb.address.fromHex(hexAddress)
    } catch {
      return null
    }
  }
}
