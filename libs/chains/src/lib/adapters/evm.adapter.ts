import { type EVMBlockchain, RequiredConfirmations, Token, TokenService } from "@share"
import { ethers, HDNodeWallet, Interface, JsonRpcProvider, Wallet } from "ethers"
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

const ERC20_ABI = [
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "function balanceOf(address owner) view returns (uint256)",
  "function transfer(address to, uint256 amount) returns (bool)",
]

const ERC20_INTERFACE = new Interface(ERC20_ABI)
const TRANSFER_TOPIC = ethers.id("Transfer(address,address,uint256)")
const NATIVE_TRANSFER_GAS_LIMIT = 21_000n
const DEFAULT_ERC20_GAS_LIMIT = 80_000n
const FEE_BUFFER_BPS = 11_000n // +10% conservative buffer

export interface EvmAdapterOptions {
  readonly blockchain: EVMBlockchain
  readonly rpcUrl: string
  readonly requiredConfirmations?: number
  /** Optional token contract overrides (e.g. local Anvil ERC-20 contracts in E2E tests). */
  readonly tokenContracts?: Partial<Record<Token, string>>
}

export class EvmAdapter implements ChainAdapter {
  readonly family = "evm" as const
  readonly blockchain: EVMBlockchain
  readonly capabilities: ChainCapabilities = {
    supportsTokens: true,
    requiresMemo: false,
    requiresEnergyFunding: true,
    feeAccounting: "conservative_buffer",
  }

  private readonly provider: JsonRpcProvider
  private readonly requiredConfirmations: number
  private readonly contractToToken = new Map<string, Token>()
  private readonly tokenToContract = new Map<Token, string>()

  constructor(options: EvmAdapterOptions) {
    this.blockchain = options.blockchain
    this.provider = new JsonRpcProvider(options.rpcUrl, undefined, { staticNetwork: true, cacheTimeout: -1 })
    this.requiredConfirmations = options.requiredConfirmations ?? RequiredConfirmations[options.blockchain]

    const networkTokens = TokenService.networks[options.blockchain]
    for (const [tokenKey, meta] of Object.entries(networkTokens)) {
      const token = tokenKey as Token
      const contract = options.tokenContracts?.[token] ?? meta?.contract ?? null
      if (contract) {
        const lower = contract.toLowerCase()
        this.contractToToken.set(lower, token)
        this.tokenToContract.set(token, lower)
      }
    }
    if (options.tokenContracts) {
      for (const [tokenKey, contract] of Object.entries(options.tokenContracts)) {
        if (!contract) continue
        const token = tokenKey as Token
        const lower = contract.toLowerCase()
        this.contractToToken.set(lower, token)
        this.tokenToContract.set(token, lower)
      }
    }
  }

  deriveAddress(input: DeriveAddressInput): Promise<DerivedAddress> {
    const derivationPath = `m/44'/60'/0'/0/${input.derivationIndex}`
    const node = HDNodeWallet.fromSeed(Uint8Array.from(Buffer.from(input.seedHex, "hex"))).derivePath(derivationPath)
    return Promise.resolve({
      address: node.address.toLowerCase(),
      derivationPath,
      memo: null,
    })
  }

  validateAddress(address: string): boolean {
    return ethers.isAddress(address)
  }

  async getHeight(): Promise<number> {
    return this.provider.getBlockNumber()
  }

  async scanRange(fromHeight: number, toHeight: number, watchSet: WatchSet): Promise<ObservedDeposit[]> {
    if (toHeight < fromHeight || watchSet.addresses.size === 0) {
      return []
    }

    const watchedLower = new Set<string>()
    for (const addr of watchSet.addresses) {
      watchedLower.add(addr.toLowerCase())
    }

    const deposits: ObservedDeposit[] = []
    const nativeToken = TokenService.getNativeToken(this.blockchain)

    // 1. Scan native value transfers block-by-block and verify receipt status === 1
    for (let height = fromHeight; height <= toHeight; height++) {
      const block = await this.provider.getBlock(height, true)
      if (!block) continue

      for (const tx of block.prefetchedTransactions) {
        if (!tx.to || tx.value <= 0n) continue
        const recipient = tx.to.toLowerCase()
        if (!watchedLower.has(recipient)) continue

        const receipt = await this.provider.getTransactionReceipt(tx.hash)
        if (!receipt || receipt.status !== 1) continue

        deposits.push({
          blockchain: this.blockchain,
          txid: tx.hash,
          transferIndex: 0,
          token: nativeToken,
          contract: null,
          from: tx.from.toLowerCase(),
          to: recipient,
          memo: null,
          amountMinor: tx.value,
          blockNumber: height,
        })
      }
    }

    // 2. Scan ERC-20 Transfer logs for known token contracts in one range query
    const trackedContracts = [...this.contractToToken.keys()]
    if (trackedContracts.length > 0) {
      const logs = await this.provider.getLogs({
        fromBlock: fromHeight,
        toBlock: toHeight,
        address: trackedContracts,
        topics: [TRANSFER_TOPIC],
      })

      const verifiedReceipts = new Map<string, boolean>()

      for (const log of logs) {
        const contractAddr = log.address.toLowerCase()
        const token = this.contractToToken.get(contractAddr)
        if (!token) continue

        let parsed: ethers.LogDescription | null = null
        try {
          parsed = ERC20_INTERFACE.parseLog({ topics: [...log.topics], data: log.data })
        } catch {
          continue
        }
        if (!parsed || parsed.name !== "Transfer") continue

        const from = String(parsed.args[0]).toLowerCase()
        const to = String(parsed.args[1]).toLowerCase()
        const value = BigInt(parsed.args[2] as bigint)

        if (value <= 0n || !watchedLower.has(to)) continue

        let txOk = verifiedReceipts.get(log.transactionHash)
        if (txOk === undefined) {
          const receipt = await this.provider.getTransactionReceipt(log.transactionHash)
          txOk = Boolean(receipt && receipt.status === 1)
          verifiedReceipts.set(log.transactionHash, txOk)
        }
        if (!txOk) continue

        deposits.push({
          blockchain: this.blockchain,
          txid: log.transactionHash,
          transferIndex: log.index,
          token,
          contract: contractAddr,
          from,
          to,
          memo: null,
          amountMinor: value,
          blockNumber: log.blockNumber,
        })
      }
    }

    return deposits
  }

  async checkTransaction(txid: string): Promise<TxConfirmationStatus> {
    const receipt = await this.provider.getTransactionReceipt(txid)
    if (!receipt) {
      return { state: "not_found" }
    }
    if (receipt.status !== 1) {
      return { state: "failed", reason: "EVM transaction reverted (status !== 1)" }
    }

    const tip = await this.provider.getBlockNumber()
    const confirmations = Math.max(0, tip - receipt.blockNumber + 1)
    if (confirmations >= this.requiredConfirmations) {
      const gasPrice = receipt.gasPrice ?? 0n
      // OP Stack L2 receipts (Optimism / Base) expose `l1Fee` directly on the same receipt (0 extra RPCs).
      const rawL1Fee = (receipt as { l1Fee?: bigint | string }).l1Fee
      const l1Fee =
        typeof rawL1Fee === "bigint"
          ? rawL1Fee
          : typeof rawL1Fee === "string" && rawL1Fee.length > 0
            ? BigInt(rawL1Fee)
            : 0n
      return {
        state: "confirmed",
        confirmations,
        blockNumber: receipt.blockNumber,
        actualFeeMinor: receipt.gasUsed * gasPrice + l1Fee,
      }
    }

    return {
      state: "pending",
      confirmations,
      blockNumber: receipt.blockNumber,
    }
  }

  async estimateFee(request: TransferRequest): Promise<FeeEstimate> {
    const nativeToken = TokenService.getNativeToken(this.blockchain)
    const feeData = await this.provider.getFeeData()
    const gasPrice = feeData.maxFeePerGas ?? feeData.gasPrice ?? 1_000_000_000n

    let gasLimit = NATIVE_TRANSFER_GAS_LIMIT
    if (!TokenService.isNativeToken(request.token, this.blockchain)) {
      const contract = this.tokenToContract.get(request.token)
      if (!contract) {
        throw new Error(`No ERC-20 contract configured for ${request.token} on ${this.blockchain}`)
      }
      const data = ERC20_INTERFACE.encodeFunctionData("transfer", [request.to, request.amountMinor])
      try {
        const estimated = await this.provider.estimateGas({ from: request.from, to: contract, data })
        gasLimit = (estimated * 12_000n) / 10_000n
      } catch {
        gasLimit = DEFAULT_ERC20_GAS_LIMIT
      }
    }

    const feeMinor = (gasLimit * gasPrice * FEE_BUFFER_BPS) / 10_000n
    return { feeMinor, feeToken: nativeToken }
  }

  async buildAndSignTransfer(request: SignedTransferRequest): Promise<BuiltTransfer> {
    const derivationPath = `m/44'/60'/0'/0/${request.derivationIndex}`
    const node = HDNodeWallet.fromSeed(Uint8Array.from(Buffer.from(request.seedHex, "hex"))).derivePath(derivationPath)
    const wallet = new Wallet(node.privateKey, this.provider)

    const [nonce, network, feeData] = await Promise.all([
      this.provider.getTransactionCount(wallet.address, "pending"),
      this.provider.getNetwork(),
      this.provider.getFeeData(),
    ])

    const isNative = TokenService.isNativeToken(request.token, this.blockchain)
    let to = request.to
    let value = request.amountMinor
    let data = "0x"
    let gasLimit = NATIVE_TRANSFER_GAS_LIMIT

    if (!isNative) {
      const contract = this.tokenToContract.get(request.token)
      if (!contract) {
        throw new Error(`No ERC-20 contract configured for ${request.token} on ${this.blockchain}`)
      }
      to = contract
      value = 0n
      data = ERC20_INTERFACE.encodeFunctionData("transfer", [request.to, request.amountMinor])
      try {
        const estimated = await this.provider.estimateGas({ from: wallet.address, to, data })
        gasLimit = (estimated * 12_000n) / 10_000n
      } catch {
        gasLimit = DEFAULT_ERC20_GAS_LIMIT
      }
    }

    const maxFeePerGas = feeData.maxFeePerGas ?? feeData.gasPrice ?? 1_000_000_000n
    const maxPriorityFeePerGas = feeData.maxPriorityFeePerGas ?? 1_000_000_000n
    const feeMinor = gasLimit * maxFeePerGas
    if (request.maxFeeMinor !== undefined && feeMinor > request.maxFeeMinor) {
      throw new Error(
        `Estimated EVM fee (${feeMinor.toString()} wei) exceeds maxFeeMinor (${request.maxFeeMinor.toString()} wei)`,
      )
    }

    const txRequest: ethers.TransactionRequest = {
      chainId: network.chainId,
      nonce,
      to,
      value,
      data,
      gasLimit,
      type: feeData.maxFeePerGas ? 2 : 0,
      ...(feeData.maxFeePerGas
        ? {
            maxFeePerGas,
            maxPriorityFeePerGas: maxPriorityFeePerGas > maxFeePerGas ? maxFeePerGas : maxPriorityFeePerGas,
          }
        : { gasPrice: maxFeePerGas }),
    }

    const rawTx = await wallet.signTransaction(txRequest)
    const txid = ethers.keccak256(rawTx)

    return { txid, rawTx, feeMinor }
  }

  async broadcast(rawTx: string): Promise<{ readonly txid: string }> {
    let expectedTxid: string
    try {
      expectedTxid = ethers.keccak256(rawTx)
    } catch (error) {
      throw new BroadcastRejectedError(`EVM broadcast rejected: invalid signed transaction (${String(error)})`)
    }

    try {
      const response = await this.provider.broadcastTransaction(rawTx)
      return { txid: response.hash }
    } catch (error) {
      const errObj = error as {
        message?: string
        shortMessage?: string
        code?: string | number
        info?: { error?: { message?: string; code?: number } }
        error?: { message?: string; code?: number }
      }
      const combined = [errObj.message, errObj.shortMessage, errObj.info?.error?.message, errObj.error?.message]
        .filter((s): s is string => typeof s === "string")
        .join(" | ")
      const lower = combined.toLowerCase()

      if (
        lower.includes("already known") ||
        lower.includes("already_exists") ||
        lower.includes("known transaction") ||
        lower.includes("tx already in mempool") ||
        lower.includes("transaction already imported")
      ) {
        return { txid: expectedTxid }
      }

      // On mined transactions, Ethereum nodes often reject a re-broadcast with "nonce too low"
      // before checking duplicate hash. Verify whether this exact txid already exists on-chain.
      if (lower.includes("nonce too low") || lower.includes("nonce has already been used")) {
        try {
          const existing = await this.provider.getTransaction(expectedTxid)
          if (existing) {
            return { txid: expectedTxid }
          }
        } catch {
          // Ignore lookup failure and fall through to rejection
        }
        throw new BroadcastRejectedError(`EVM broadcast rejected: ${combined}`, errObj.code)
      }

      if (
        lower.includes("insufficient funds") ||
        lower.includes("replacement transaction underpriced") ||
        lower.includes("intrinsic gas too low") ||
        lower.includes("exceeds block gas limit") ||
        lower.includes("invalid sender") ||
        lower.includes("oversized data") ||
        lower.includes("rlp:")
      ) {
        throw new BroadcastRejectedError(`EVM broadcast rejected: ${combined}`, errObj.code)
      }

      throw error
    }
  }

  async getBalance(address: string, token: Token): Promise<bigint> {
    if (TokenService.isNativeToken(token, this.blockchain)) {
      return this.provider.getBalance(address)
    }
    const contractAddr = this.tokenToContract.get(token)
    if (!contractAddr) {
      throw new Error(`No ERC-20 contract configured for ${token} on ${this.blockchain}`)
    }
    const data = ERC20_INTERFACE.encodeFunctionData("balanceOf", [address])
    const raw = await this.provider.call({ to: contractAddr, data })
    const [balance] = ERC20_INTERFACE.decodeFunctionResult("balanceOf", raw)
    return BigInt(balance as bigint)
  }

  destroy(): void {
    this.provider.destroy()
  }
}
