import { Blockchain, RequiredConfirmations, Token, TokenService } from "@share"
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferInstruction,
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token"
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js"
import bs58 from "bs58"
import crypto from "node:crypto"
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

const BASE_SOLANA_SIGNATURE_FEE_LAMPORTS = 5_000n
const ATA_RENT_EXEMPT_LAMPORTS = 2_039_280n // Standard 165-byte SPL Associated Token Account rent exemption
const DEFAULT_SOLANA_COMPUTE_UNITS = 200_000n

export interface SolanaAdapterOptions {
  readonly rpcUrl: string
  readonly requiredConfirmations?: number
  /** Optional priority fee in micro-lamports per compute unit (0 = disabled). */
  readonly priorityFeeMicroLamports?: number
  /** Optional SPL mint overrides for local Surfpool E2E testing. */
  readonly tokenMints?: Partial<Record<Token, string>>
}

export class SolanaAdapter implements ChainAdapter {
  readonly family = "solana" as const
  readonly blockchain = Blockchain.Solana
  readonly capabilities: ChainCapabilities = {
    supportsTokens: true,
    requiresMemo: false,
    requiresEnergyFunding: true,
    feeAccounting: "exact",
  }

  private readonly rpcUrl: string
  private readonly connection: Connection
  private readonly requiredConfirmations: number
  private readonly priorityFeeMicroLamports: number
  private readonly mintToToken = new Map<string, Token>()
  private readonly tokenToMint = new Map<Token, string>()
  /** Cache of recipient ATAs confirmed to exist on-chain (avoids redundant getAccountInfo calls). */
  private readonly existingAtaCache = new Set<string>()

  constructor(options: SolanaAdapterOptions) {
    this.rpcUrl = options.rpcUrl
    this.connection = new Connection(options.rpcUrl, "confirmed")
    this.requiredConfirmations = options.requiredConfirmations ?? RequiredConfirmations[Blockchain.Solana]
    this.priorityFeeMicroLamports = options.priorityFeeMicroLamports ?? 0

    const networkTokens = TokenService.networks[Blockchain.Solana]
    for (const [tokenKey, meta] of Object.entries(networkTokens)) {
      const token = tokenKey as Token
      const mint = options.tokenMints?.[token] ?? meta?.contract ?? null
      if (mint) {
        this.mintToToken.set(mint, token)
        this.tokenToMint.set(token, mint)
      }
    }
    if (options.tokenMints) {
      for (const [tokenKey, mint] of Object.entries(options.tokenMints)) {
        if (!mint) continue
        const token = tokenKey as Token
        this.mintToToken.set(mint, token)
        this.tokenToMint.set(token, mint)
      }
    }
  }

  deriveAddress(input: DeriveAddressInput): Promise<DerivedAddress> {
    const keypair = this.deriveKeypair(input.seedHex, input.derivationIndex)
    return Promise.resolve({
      address: keypair.publicKey.toBase58(),
      derivationPath: `m/44'/501'/${input.derivationIndex}'/0'`,
      memo: null,
    })
  }

  validateAddress(address: string): boolean {
    try {
      const key = new PublicKey(address)
      return key.toBase58() === address
    } catch {
      return false
    }
  }

  async getHeight(): Promise<number> {
    return this.connection.getSlot("confirmed")
  }

  async scanRange(fromHeight: number, toHeight: number, watchSet: WatchSet): Promise<ObservedDeposit[]> {
    if (toHeight < fromHeight || watchSet.addresses.size === 0) {
      return []
    }

    const deposits: ObservedDeposit[] = []

    for (let slot = fromHeight; slot <= toHeight; slot++) {
      const block = await this.rpcGetBlock(slot)
      if (!block?.transactions) continue

      for (const tx of block.transactions) {
        // Never credit failed Solana transactions
        if (!tx.meta || tx.meta.err !== null) continue

        const txid = tx.transaction?.signatures?.[0]
        if (!txid) continue

        const rawKeys = tx.transaction?.message?.accountKeys ?? []
        const staticKeys = rawKeys.map((entry) => (typeof entry === "string" ? entry : entry.pubkey))
        const allKeys = [
          ...staticKeys,
          ...(tx.meta.loadedAddresses?.writable ?? []),
          ...(tx.meta.loadedAddresses?.readonly ?? []),
        ]

        // 1. Native SOL balance increases for watched addresses
        for (let idx = 0; idx < allKeys.length; idx++) {
          const account = allKeys[idx]
          if (!watchSet.addresses.has(account)) continue

          const pre = BigInt(tx.meta.preBalances?.[idx] ?? 0)
          const post = BigInt(tx.meta.postBalances?.[idx] ?? 0)
          const delta = post - pre
          if (delta <= 0n) continue

          deposits.push({
            blockchain: Blockchain.Solana,
            txid,
            transferIndex: idx,
            token: Token.SOL,
            contract: null,
            from: allKeys[0] ?? null,
            to: account,
            memo: null,
            amountMinor: delta,
            blockNumber: slot,
          })
        }

        // 2. SPL Token balance increases verified by mint address + owner in watchSet
        const preMap = new Map<string, bigint>()
        for (const pre of tx.meta.preTokenBalances ?? []) {
          if (!pre.owner || !this.mintToToken.has(pre.mint)) continue
          const key = `${pre.accountIndex}:${pre.mint}`
          preMap.set(key, BigInt(pre.uiTokenAmount.amount))
        }

        for (const post of tx.meta.postTokenBalances ?? []) {
          if (!post.owner || !watchSet.addresses.has(post.owner)) continue
          const token = this.mintToToken.get(post.mint)
          if (!token) continue

          const key = `${post.accountIndex}:${post.mint}`
          const prevAmount = preMap.get(key) ?? 0n
          const nextAmount = BigInt(post.uiTokenAmount.amount)
          const delta = nextAmount - prevAmount
          if (delta <= 0n) continue

          deposits.push({
            blockchain: Blockchain.Solana,
            txid,
            transferIndex: 1000 + post.accountIndex,
            token,
            contract: post.mint,
            from: allKeys[0] ?? null,
            to: post.owner,
            memo: null,
            amountMinor: delta,
            blockNumber: slot,
          })
        }
      }
    }

    return deposits
  }

  async checkTransaction(txid: string, meta?: unknown): Promise<TxConfirmationStatus> {
    const { value } = await this.connection.getSignatureStatuses([txid], { searchTransactionHistory: true })
    const status = value[0]
    if (!status) {
      const lastValidBlockHeight =
        typeof meta === "object" &&
        meta !== null &&
        "lastValidBlockHeight" in meta &&
        typeof meta.lastValidBlockHeight === "number"
          ? meta.lastValidBlockHeight
          : null

      if (lastValidBlockHeight !== null) {
        try {
          const currentBlockHeight = await this.connection.getBlockHeight("confirmed")
          if (currentBlockHeight > lastValidBlockHeight) {
            return {
              state: "failed",
              reason: `Solana tx blockhash expired (lastValidBlockHeight: ${lastValidBlockHeight}, current: ${currentBlockHeight})`,
            }
          }
        } catch {
          // Transient RPC issue fetching block height
        }
      }
      return { state: "not_found" }
    }
    if (status.err) {
      return { state: "failed", reason: JSON.stringify(status.err) }
    }

    const isFinalized = status.confirmationStatus === "finalized"
    const isConfirmed = status.confirmationStatus === "confirmed"
    const confirmations = isFinalized ? this.requiredConfirmations : (status.confirmations ?? (isConfirmed ? 1 : 0))

    if (isFinalized || confirmations >= this.requiredConfirmations) {
      const isSpl = typeof meta === "object" && meta !== null && "isSpl" in meta && meta.isSpl === true
      const fee = await this.rpcGetTransactionFee(txid, isSpl)
      return {
        state: "confirmed",
        confirmations,
        blockNumber: status.slot,
        actualFeeMinor: fee ?? BASE_SOLANA_SIGNATURE_FEE_LAMPORTS,
      }
    }

    return {
      state: "pending",
      confirmations,
      blockNumber: status.slot,
    }
  }

  async estimateFee(request: TransferRequest): Promise<FeeEstimate> {
    const priorityLamports =
      this.priorityFeeMicroLamports > 0
        ? (DEFAULT_SOLANA_COMPUTE_UNITS * BigInt(this.priorityFeeMicroLamports) + 999_999n) / 1_000_000n
        : 0n
    let feeMinor = BASE_SOLANA_SIGNATURE_FEE_LAMPORTS + priorityLamports

    if (request.token !== Token.SOL) {
      const mintStr = this.tokenToMint.get(request.token)
      if (mintStr) {
        const destAta = getAssociatedTokenAddressSync(
          new PublicKey(mintStr),
          new PublicKey(request.to),
          false,
          TOKEN_PROGRAM_ID,
        )
        const ataKey = destAta.toBase58()
        if (!this.existingAtaCache.has(ataKey)) {
          try {
            const accountInfo = await this.connection.getAccountInfo(destAta, "confirmed")
            if (accountInfo) {
              this.existingAtaCache.add(ataKey)
            } else {
              feeMinor += ATA_RENT_EXEMPT_LAMPORTS
            }
          } catch {
            // Conservatively include ATA creation rent if RPC check is unavailable
            feeMinor += ATA_RENT_EXEMPT_LAMPORTS
          }
        }
      }
    }

    return {
      feeMinor,
      feeToken: Token.SOL,
    }
  }

  async buildAndSignTransfer(request: SignedTransferRequest): Promise<BuiltTransfer> {
    const keypair = this.deriveKeypair(request.seedHex, request.derivationIndex)
    const recipient = new PublicKey(request.to)
    const { blockhash, lastValidBlockHeight } = await this.connection.getLatestBlockhash("confirmed")

    const tx = new Transaction({
      feePayer: keypair.publicKey,
      recentBlockhash: blockhash,
    })

    if (this.priorityFeeMicroLamports > 0) {
      tx.add(
        ComputeBudgetProgram.setComputeUnitPrice({
          microLamports: this.priorityFeeMicroLamports,
        }),
      )
    }

    if (request.token === Token.SOL) {
      tx.add(
        SystemProgram.transfer({
          fromPubkey: keypair.publicKey,
          toPubkey: recipient,
          lamports: request.amountMinor,
        }),
      )
    } else {
      const mintStr = this.tokenToMint.get(request.token)
      if (!mintStr) {
        throw new Error(`No SPL mint configured for ${request.token} on Solana`)
      }
      const mint = new PublicKey(mintStr)
      const sourceAta = getAssociatedTokenAddressSync(mint, keypair.publicKey, false, TOKEN_PROGRAM_ID)
      const destAta = getAssociatedTokenAddressSync(mint, recipient, false, TOKEN_PROGRAM_ID)
      // Ensure recipient ATA exists atomically (no-op if already initialized).
      tx.add(
        createAssociatedTokenAccountIdempotentInstruction(
          keypair.publicKey,
          destAta,
          recipient,
          mint,
          TOKEN_PROGRAM_ID,
        ),
        createTransferInstruction(sourceAta, destAta, keypair.publicKey, request.amountMinor, [], TOKEN_PROGRAM_ID),
      )
    }

    tx.sign(keypair)
    const serialized = tx.serialize()
    const signature = tx.signatures[0]?.signature
    if (!signature) {
      throw new Error("Failed to sign Solana transaction")
    }

    const txid = bs58.encode(signature)
    const priorityLamports =
      this.priorityFeeMicroLamports > 0
        ? (DEFAULT_SOLANA_COMPUTE_UNITS * BigInt(this.priorityFeeMicroLamports) + 999_999n) / 1_000_000n
        : 0n
    const baseAndPriorityFee = BASE_SOLANA_SIGNATURE_FEE_LAMPORTS + priorityLamports
    if (request.maxFeeMinor !== undefined && baseAndPriorityFee > request.maxFeeMinor) {
      throw new Error(
        `Estimated Solana fee (${baseAndPriorityFee.toString()} lamports) exceeds maxFeeMinor (${request.maxFeeMinor.toString()} lamports)`,
      )
    }

    return {
      txid,
      rawTx: serialized.toString("base64"),
      feeMinor: baseAndPriorityFee,
      meta: { lastValidBlockHeight, isSpl: request.token !== Token.SOL },
    }
  }

  async broadcast(rawTx: string): Promise<{ readonly txid: string }> {
    const rawBuffer = Buffer.from(rawTx, "base64")
    let expectedTxid: string | null = null
    try {
      const parsed = Transaction.from(rawBuffer)
      const sig = parsed.signatures[0]?.signature
      if (sig) {
        expectedTxid = bs58.encode(sig)
      }
    } catch (error) {
      throw new BroadcastRejectedError(`Solana broadcast rejected: invalid transaction payload (${String(error)})`)
    }

    try {
      const txid = await this.connection.sendRawTransaction(rawBuffer, {
        skipPreflight: false,
        preflightCommitment: "confirmed",
      })
      return { txid }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      const lower = msg.toLowerCase()
      if (expectedTxid && (lower.includes("already been processed") || lower.includes("alreadyprocessed"))) {
        return { txid: expectedTxid }
      }
      if (
        lower.includes("simulation failed") ||
        lower.includes("insufficient funds") ||
        lower.includes("blockhash not found") ||
        lower.includes("custom program error") ||
        lower.includes("attempt to debit an account") ||
        lower.includes("invalid account data")
      ) {
        throw new BroadcastRejectedError(`Solana broadcast rejected: ${msg}`)
      }
      throw error
    }
  }

  async getBalance(address: string, token: Token): Promise<bigint> {
    const owner = new PublicKey(address)
    if (token === Token.SOL) {
      return BigInt(await this.connection.getBalance(owner, "confirmed"))
    }
    const mintStr = this.tokenToMint.get(token)
    if (!mintStr) {
      throw new Error(`No SPL mint configured for ${token} on Solana`)
    }
    const ata = getAssociatedTokenAddressSync(new PublicKey(mintStr), owner, false, TOKEN_PROGRAM_ID)
    try {
      const res = await this.connection.getTokenAccountBalance(ata, "confirmed")
      return BigInt(res.value.amount)
    } catch {
      return 0n
    }
  }

  private async rpcGetBlock(slot: number): Promise<{
    transactions?: Array<{
      meta?: {
        err: unknown
        preBalances?: number[]
        postBalances?: number[]
        loadedAddresses?: { writable?: string[]; readonly?: string[] }
        preTokenBalances?: Array<{
          accountIndex: number
          mint: string
          owner?: string
          uiTokenAmount: { amount: string }
        }>
        postTokenBalances?: Array<{
          accountIndex: number
          mint: string
          owner?: string
          uiTokenAmount: { amount: string }
        }>
      } | null
      transaction?: {
        signatures?: string[]
        message?: {
          accountKeys?: Array<string | { pubkey: string }>
        }
      }
    }>
  } | null> {
    try {
      const res = await fetch(this.rpcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "getBlock",
          params: [
            slot,
            {
              commitment: "confirmed",
              encoding: "json",
              maxSupportedTransactionVersion: 0,
              transactionDetails: "full",
              rewards: false,
            },
          ],
        }),
        signal: AbortSignal.timeout(15_000),
      })
      const body = (await res.json()) as { result?: unknown; error?: unknown }
      if (body.error || !body.result) {
        return null
      }
      return body.result as ReturnType<SolanaAdapter["rpcGetBlock"]> extends Promise<infer T> ? T : never
    } catch {
      return null
    }
  }

  private async rpcGetTransactionFee(txid: string, includePayerSolDelta = false): Promise<bigint | null> {
    try {
      const res = await fetch(this.rpcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "getTransaction",
          params: [txid, { commitment: "confirmed", encoding: "json", maxSupportedTransactionVersion: 0 }],
        }),
        signal: AbortSignal.timeout(15_000),
      })
      const body = (await res.json()) as {
        result?: {
          meta?: {
            fee?: number
            preBalances?: number[]
            postBalances?: number[]
          }
        } | null
      }
      const meta = body.result?.meta
      if (!meta) return null

      // For SPL token transfers, feePayer SOL delta captures both tx fee AND ATA creation rent
      // using the exact same getTransaction response (zero extra RPC calls).
      if (
        includePayerSolDelta &&
        typeof meta.preBalances?.[0] === "number" &&
        typeof meta.postBalances?.[0] === "number"
      ) {
        const delta = BigInt(meta.preBalances[0]) - BigInt(meta.postBalances[0])
        if (delta > 0n) {
          return delta
        }
      }

      if (typeof meta.fee === "number") {
        return BigInt(meta.fee)
      }
      return null
    } catch {
      return null
    }
  }

  private deriveKeypair(seedHex: string, derivationIndex: number): Keypair {
    const derived = crypto
      .createHmac("sha512", Buffer.from(seedHex, "hex"))
      .update(`solana:${derivationIndex}`)
      .digest()
      .subarray(0, 32)
    return Keypair.fromSeed(new Uint8Array(derived))
  }
}
