import { Blockchain, type BVMBlockchain, RequiredConfirmations, TokenService } from "@share"
import { NeverError } from "@share/errors"
import { Numeric } from "@share/numeric"
import { BIP32Factory, type TinySecp256k1Interface } from "bip32"
import * as bitcoin from "bitcoinjs-lib"
import * as ecc from "tiny-secp256k1"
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

const bip32 = BIP32Factory(ecc as unknown as TinySecp256k1Interface)

class UtxoRpcError extends Error {
  constructor(
    public readonly method: string,
    public readonly code: number,
    public readonly rpcMessage: string,
  ) {
    super(`UTXO RPC error (${method}): [${code}] ${rpcMessage}`)
    this.name = "UtxoRpcError"
  }
}

const LITECOIN_MAINNET: bitcoin.Network = {
  messagePrefix: "\x19Litecoin Signed Message:\n",
  bech32: "ltc",
  bip32: { public: 0x019da462, private: 0x019d9cfe },
  pubKeyHash: 0x30,
  scriptHash: 0x32,
  wif: 0xb0,
}

const DOGECOIN_MAINNET: bitcoin.Network = {
  messagePrefix: "\x19Dogecoin Signed Message:\n",
  bech32: "doge",
  bip32: { public: 0x02facafd, private: 0x02fac398 },
  pubKeyHash: 0x1e,
  scriptHash: 0x16,
  wif: 0x9e,
}

export type UtxoNetworkVariant = "mainnet" | "testnet" | "regtest"

export interface UtxoAdapterOptions {
  readonly blockchain: BVMBlockchain
  readonly rpcUrl: string
  readonly networkVariant?: UtxoNetworkVariant
  readonly requiredConfirmations?: number
  readonly feeRateSatPerVb?: number
}

interface RpcResponse<T> {
  result?: T
  error?: { code: number; message: string } | null
}

interface RpcBlock {
  height: number
  tx: Array<{
    txid: string
    hex?: string
    vin: Array<{ coinbase?: string }>
    vout: Array<{
      n: number
      value: number | string
      scriptPubKey?: {
        address?: string
        addresses?: string[]
        hex?: string
      }
    }>
  }>
}

interface RpcRawTx {
  txid: string
  confirmations?: number
  blockhash?: string
}

interface SpendableUtxo {
  txid: string
  vout: number
  valueMinor: bigint
  scriptPubKeyHex: string
  rawTxHex?: string
  /** Optional per-input HD credentials for multi-wallet UTXO consolidation PSBTs. */
  seedHex?: string
  derivationIndex?: number
}

function resolveNetwork(blockchain: BVMBlockchain, variant: UtxoNetworkVariant): bitcoin.Network {
  if (blockchain === Blockchain.Bitcoin) {
    if (variant === "regtest") return bitcoin.networks.regtest
    if (variant === "testnet") return bitcoin.networks.testnet
    return bitcoin.networks.bitcoin
  }
  if (blockchain === Blockchain.Litecoin) {
    return variant === "regtest" ? bitcoin.networks.regtest : LITECOIN_MAINNET
  }
  if (blockchain === Blockchain.Dogecoin) {
    return variant === "regtest" ? bitcoin.networks.regtest : DOGECOIN_MAINNET
  }
  throw new NeverError(blockchain)
}

function coinTypeFor(blockchain: BVMBlockchain): number {
  switch (blockchain) {
    case Blockchain.Bitcoin:
      return 0
    case Blockchain.Litecoin:
      return 2
    case Blockchain.Dogecoin:
      return 3
    default:
      throw new NeverError(blockchain)
  }
}

export class UtxoAdapter implements ChainAdapter {
  readonly family = "utxo" as const
  readonly blockchain: BVMBlockchain
  readonly capabilities: ChainCapabilities = {
    supportsTokens: false,
    requiresMemo: false,
    requiresEnergyFunding: false,
    feeAccounting: "conservative_buffer",
  }

  private readonly rpcEndpoint: string
  private readonly authHeader: string | undefined
  private readonly network: bitcoin.Network
  private readonly useSegwit: boolean
  private readonly requiredConfirmations: number
  private readonly defaultFeeRateSatPerVb: number
  private readonly dustThresholdMinor: bigint

  constructor(options: UtxoAdapterOptions) {
    this.blockchain = options.blockchain
    this.network = resolveNetwork(options.blockchain, options.networkVariant ?? "mainnet")
    this.useSegwit = options.blockchain !== Blockchain.Dogecoin
    this.requiredConfirmations = options.requiredConfirmations ?? RequiredConfirmations[options.blockchain]
    this.defaultFeeRateSatPerVb = options.feeRateSatPerVb ?? (options.blockchain === Blockchain.Dogecoin ? 100 : 10)
    this.dustThresholdMinor = options.blockchain === Blockchain.Dogecoin ? 1_000_000n : 546n

    const parsed = new URL(options.rpcUrl)
    if (parsed.username || parsed.password) {
      const credentials = `${decodeURIComponent(parsed.username)}:${decodeURIComponent(parsed.password)}`
      this.authHeader = `Basic ${Buffer.from(credentials, "utf8").toString("base64")}`
      parsed.username = ""
      parsed.password = ""
    }
    this.rpcEndpoint = parsed.toString()
  }

  deriveAddress(input: DeriveAddressInput): Promise<DerivedAddress> {
    const purpose = this.useSegwit ? 84 : 44
    const coinType = coinTypeFor(this.blockchain)
    const derivationPath = `m/${purpose}'/${coinType}'/0'/0/${input.derivationIndex}`
    const root = bip32.fromSeed(Uint8Array.from(Buffer.from(input.seedHex, "hex")), this.network)
    const child = root.derivePath(derivationPath)
    const pubkey = Buffer.from(child.publicKey)

    const payment = this.useSegwit
      ? bitcoin.payments.p2wpkh({ pubkey, network: this.network })
      : bitcoin.payments.p2pkh({ pubkey, network: this.network })

    if (!payment.address) {
      throw new Error(`Failed to derive ${this.blockchain} address at ${derivationPath}`)
    }

    return Promise.resolve({
      address: this.useSegwit ? payment.address.toLowerCase() : payment.address,
      derivationPath,
      memo: null,
    })
  }

  validateAddress(address: string): boolean {
    try {
      bitcoin.address.toOutputScript(address, this.network)
      return true
    } catch {
      return false
    }
  }

  async getHeight(): Promise<number> {
    return this.rpcCall<number>("getblockcount", [])
  }

  async scanRange(fromHeight: number, toHeight: number, watchSet: WatchSet): Promise<ObservedDeposit[]> {
    if (toHeight < fromHeight || watchSet.addresses.size === 0) {
      return []
    }

    const nativeToken = TokenService.getNativeToken(this.blockchain)
    const watched = new Set<string>([...watchSet.addresses].map((a) => (this.useSegwit ? a.toLowerCase() : a)))
    const deposits: ObservedDeposit[] = []

    for (let height = fromHeight; height <= toHeight; height++) {
      const blockHash = await this.rpcCall<string>("getblockhash", [height])
      const block = await this.rpcCall<RpcBlock>("getblock", [blockHash, 2])

      for (const tx of block.tx) {
        // Coinbase outputs cannot be spent for 100 blocks; exclude them from merchant deposits.
        if (tx.vin.some((input) => typeof input.coinbase === "string")) {
          continue
        }

        for (const vout of tx.vout) {
          const rawAddress = vout.scriptPubKey?.address ?? vout.scriptPubKey?.addresses?.[0]
          if (!rawAddress) continue

          const normalizedAddress = this.useSegwit ? rawAddress.toLowerCase() : rawAddress
          if (!watched.has(normalizedAddress)) continue

          // Convert via decimal string arithmetic (Numeric -> bigint minor units), never float multiplication.
          const amountMinor = TokenService.toMinorUnits(new Numeric(String(vout.value)), {
            token: nativeToken,
            blockchain: this.blockchain,
          })
          if (amountMinor <= 0n) continue

          deposits.push({
            blockchain: this.blockchain,
            txid: tx.txid,
            transferIndex: vout.n,
            token: nativeToken,
            contract: null,
            from: null,
            to: normalizedAddress,
            memo: null,
            amountMinor,
            blockNumber: height,
            utxoData: [
              {
                txid: tx.txid,
                vout: vout.n,
                valueMinor: amountMinor.toString(),
                scriptPubKeyHex: vout.scriptPubKey?.hex ?? "",
                ...(!this.useSegwit && tx.hex ? { rawTxHex: tx.hex } : {}),
              },
            ],
          })
        }
      }
    }

    return deposits
  }

  async checkTransaction(txid: string, meta?: unknown): Promise<TxConfirmationStatus> {
    let tx: RpcRawTx
    try {
      tx = await this.rpcCall<RpcRawTx>("getrawtransaction", [txid, true])
    } catch {
      return { state: "not_found" }
    }

    const confirmations = tx.confirmations ?? 0
    if (confirmations < 0) {
      return { state: "not_found" }
    }

    if (confirmations >= this.requiredConfirmations) {
      const blockNumber = tx.blockhash
        ? (await this.rpcCall<{ height: number }>("getblockheader", [tx.blockhash])).height
        : 0
      const feeFromMeta =
        typeof meta === "object" && meta !== null && "feeMinor" in meta && typeof meta.feeMinor === "string"
          ? BigInt(meta.feeMinor)
          : undefined
      return {
        state: "confirmed",
        confirmations,
        blockNumber,
        ...(feeFromMeta !== undefined ? { actualFeeMinor: feeFromMeta } : {}),
      }
    }

    return {
      state: "pending",
      confirmations,
      blockNumber: null,
    }
  }

  async estimateFee(request: TransferRequest): Promise<FeeEstimate> {
    const nativeToken = TokenService.getNativeToken(this.blockchain)
    const inputCount = Math.max(1, request.utxos?.length ?? 1)
    const outputCount = 2 // recipient + optional change
    const feeRateSatPerVb = await this.resolveFeeRateSatPerVb()
    // Conservative vbyte estimate (~68 vB/input SegWit or ~148 vB/input legacy + ~34 vB/output + ~12 vB overhead) with +15% buffer
    const baseVbytes = BigInt(inputCount * (this.useSegwit ? 68 : 148) + outputCount * 34 + 12)
    const feeMinor = (baseVbytes * BigInt(feeRateSatPerVb) * 115n) / 100n
    return { feeMinor, feeToken: nativeToken }
  }

  async buildAndSignTransfer(request: SignedTransferRequest): Promise<BuiltTransfer> {
    const utxos = this.parseSpendableUtxos(request.utxos)
    if (utxos.length === 0) {
      throw new Error(`No UTXOs provided to build ${this.blockchain} transfer`)
    }

    const purpose = this.useSegwit ? 84 : 44
    const coinType = coinTypeFor(this.blockchain)
    const deriveSigner = (seedHex: string, derivationIndex: number): bitcoin.Signer => {
      const derivationPath = `m/${purpose}'/${coinType}'/0'/0/${derivationIndex}`
      const root = bip32.fromSeed(Uint8Array.from(Buffer.from(seedHex, "hex")), this.network)
      const child = root.derivePath(derivationPath)
      return {
        publicKey: Buffer.from(child.publicKey),
        sign: (hash: Buffer) => Buffer.from(child.sign(Uint8Array.from(hash))),
      }
    }

    const { feeMinor } = await this.estimateFee(request)
    const totalInput = utxos.reduce((sum, u) => sum + u.valueMinor, 0n)
    const change = totalInput - request.amountMinor - feeMinor
    if (change < 0n) {
      throw new Error(`Insufficient UTXO total (${totalInput}) for amount (${request.amountMinor}) + fee (${feeMinor})`)
    }

    const psbt = new bitcoin.Psbt({
      network: this.network,
      maximumFeeRate: this.blockchain === Blockchain.Dogecoin ? 100_000 : 5_000,
    })
    for (const utxo of utxos) {
      if (this.useSegwit) {
        psbt.addInput({
          hash: utxo.txid,
          index: utxo.vout,
          witnessUtxo: {
            script: Buffer.from(utxo.scriptPubKeyHex, "hex"),
            value: Number(utxo.valueMinor),
          },
        })
      } else {
        // Legacy P2PKH chains (Dogecoin) have no SegWit; PSBT signing requires the full
        // previous funding transaction (`nonWitnessUtxo`) rather than `witnessUtxo`.
        const prevTxHex = utxo.rawTxHex || (await this.rpcCall<string>("getrawtransaction", [utxo.txid, false]))
        psbt.addInput({
          hash: utxo.txid,
          index: utxo.vout,
          nonWitnessUtxo: Buffer.from(prevTxHex, "hex"),
        })
      }
    }

    if (!Number.isSafeInteger(Number(request.amountMinor))) {
      throw new Error(`UTXO output amount exceeds safe integer range: ${request.amountMinor}`)
    }
    psbt.addOutput({
      address: request.to,
      value: Number(request.amountMinor),
    })

    // Return change above dust threshold to sender
    if (change >= this.dustThresholdMinor) {
      if (!Number.isSafeInteger(Number(change))) {
        throw new Error(`UTXO change amount exceeds safe integer range: ${change}`)
      }
      psbt.addOutput({
        address: request.from,
        value: Number(change),
      })
    }

    // Sign each input with its own HD wallet key (supports multi-wallet consolidation into 1 tx).
    const signerCache = new Map<string, bitcoin.Signer>()
    for (let idx = 0; idx < utxos.length; idx++) {
      const u = utxos[idx]
      const inputSeedHex = u.seedHex ?? request.seedHex
      const inputIndex = u.derivationIndex ?? request.derivationIndex
      const cacheKey = `${inputSeedHex}:${inputIndex}`
      let signer = signerCache.get(cacheKey)
      if (!signer) {
        signer = deriveSigner(inputSeedHex, inputIndex)
        signerCache.set(cacheKey, signer)
      }
      psbt.signInput(idx, signer)
    }

    psbt.finalizeAllInputs()
    const extracted = psbt.extractTransaction()

    const finalFeeMinor = change < this.dustThresholdMinor ? feeMinor + change : feeMinor

    return {
      txid: extracted.getId(),
      rawTx: extracted.toHex(),
      feeMinor: finalFeeMinor,
      meta: {
        spentUtxos: utxos.map((u) => `${u.txid}:${u.vout}`),
        feeMinor: finalFeeMinor.toString(),
      },
    }
  }

  async broadcast(rawTx: string): Promise<{ readonly txid: string }> {
    let expectedTxid: string
    try {
      expectedTxid = bitcoin.Transaction.fromHex(rawTx).getId()
    } catch (error) {
      throw new BroadcastRejectedError(`UTXO broadcast rejected: invalid raw transaction hex (${String(error)})`)
    }

    try {
      const txid = await this.rpcCall<string>("sendrawtransaction", [rawTx])
      return { txid }
    } catch (error) {
      if (error instanceof UtxoRpcError) {
        const msg = error.rpcMessage.toLowerCase()
        // -27: Transaction already in block chain; -25 with txn-already-known / already in mempool
        if (
          error.code === -27 ||
          msg.includes("already in block chain") ||
          msg.includes("txn-already-known") ||
          msg.includes("already in mempool")
        ) {
          return { txid: expectedTxid }
        }
        // Definitive mempool/consensus rejections (-22 decode, -25 missing/spent inputs, -26 policy/fee/script)
        if (error.code === -22 || error.code === -25 || error.code === -26) {
          throw new BroadcastRejectedError(error.message, error.code)
        }
      }
      throw error
    }
  }

  async getBalance(address: string): Promise<bigint> {
    const scan = await this.rpcCall<{ total_amount?: number | string }>("scantxoutset", ["start", [`addr(${address})`]])
    if (scan.total_amount === undefined) {
      return 0n
    }
    return TokenService.toMinorUnits(new Numeric(String(scan.total_amount)), {
      token: TokenService.getNativeToken(this.blockchain),
      blockchain: this.blockchain,
    })
  }

  private async resolveFeeRateSatPerVb(): Promise<number> {
    try {
      const smart = await this.rpcCall<{ feerate?: number; errors?: string[] }>("estimatesmartfee", [6])
      if (typeof smart.feerate === "number" && smart.feerate > 0) {
        // RPC returns BTC/kB -> convert to sat/vB (* 1e8 / 1000 = * 1e5)
        const satPerVb = Math.ceil(smart.feerate * 100_000)
        if (satPerVb > 0) {
          return Math.max(satPerVb, this.defaultFeeRateSatPerVb)
        }
      }
    } catch {
      // Regtest / mocked nodes have no fee history; fall back to configured default
    }
    return this.defaultFeeRateSatPerVb
  }

  private parseSpendableUtxos(raw: ReadonlyArray<Record<string, unknown>> | undefined): SpendableUtxo[] {
    if (!raw) return []
    return raw.map((item) => ({
      txid: String(item.txid),
      vout: Number(item.vout),
      valueMinor: BigInt(String(item.valueMinor)),
      scriptPubKeyHex: String(item.scriptPubKeyHex ?? ""),
      rawTxHex: typeof item.rawTxHex === "string" && item.rawTxHex.length > 0 ? item.rawTxHex : undefined,
      seedHex: typeof item.seedHex === "string" && item.seedHex.length > 0 ? item.seedHex : undefined,
      derivationIndex: typeof item.derivationIndex === "number" ? item.derivationIndex : undefined,
    }))
  }

  private async rpcCall<T>(method: string, params: unknown[]): Promise<T> {
    const headers: Record<string, string> = { "Content-Type": "application/json" }
    if (this.authHeader) {
      headers.Authorization = this.authHeader
    }
    const response = await fetch(this.rpcEndpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: "0xpay", method, params }),
      signal: AbortSignal.timeout(15_000),
    })

    const rawText = await response.text()
    let json: RpcResponse<T>
    try {
      json = JSON.parse(rawText) as RpcResponse<T>
    } catch {
      throw new Error(`UTXO RPC HTTP ${response.status} (${method}): ${rawText.slice(0, 200)}`)
    }
    if (json.error) {
      throw new UtxoRpcError(method, json.error.code, json.error.message)
    }
    if (json.result === undefined) {
      throw new Error(`UTXO RPC returned empty result for ${method}`)
    }
    return json.result
  }
}
