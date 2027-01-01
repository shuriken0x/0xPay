import { Blockchain, RequiredConfirmations, Token, TokenService } from "@share"
import { Address, beginCell, Cell, external, internal, SendMode, storeMessage } from "@ton/core"
import { keyPairFromSeed, type KeyPair } from "@ton/crypto"
import { TonClient, WalletContractV4 } from "@ton/ton"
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

const TON_WORKCHAIN = 0
const JETTON_TRANSFER_OP = 0x0f8a7ea5
const JETTON_TRANSFER_NOTIFICATION_OP = 0x7362d09c
const JETTON_EXCESSES_OP = 0xd53276db
const BOUNCED_PREFIX_OP = 0xffffffff
const TEXT_COMMENT_OP = 0x00000000
const DEFAULT_TON_FEE_NANOTONS = 10_000_000n // 0.01 TON conservative fee estimate
const DEFAULT_JETTON_FEE_NANOTONS = 60_000_000n // 0.06 TON forward + gas estimate

export interface TonAdapterOptions {
  readonly rpcUrl: string
  readonly apiKey?: string
  readonly requiredConfirmations?: number
  readonly testOnly?: boolean
  readonly tokenContracts?: Partial<Record<Token, string>>
}

export class TonAdapter implements ChainAdapter {
  readonly family = "ton" as const
  readonly blockchain = Blockchain.TON
  readonly capabilities: ChainCapabilities = {
    supportsTokens: true,
    requiresMemo: true,
    requiresEnergyFunding: true,
    feeAccounting: "conservative_buffer",
  }

  private readonly client: TonClient
  private readonly requiredConfirmations: number
  private readonly testOnly: boolean
  private readonly tokenToMaster = new Map<Token, string>()
  /** Immutable cache of `(ownerRawAddress:token) -> JettonWalletAddress` to avoid per-block RPC calls. */
  private readonly jettonWalletCache = new Map<string, Address>()

  constructor(options: TonAdapterOptions) {
    this.client = new TonClient({ endpoint: options.rpcUrl, apiKey: options.apiKey })
    this.requiredConfirmations = options.requiredConfirmations ?? RequiredConfirmations[Blockchain.TON]
    this.testOnly = options.testOnly ?? false

    const networkTokens = TokenService.networks[Blockchain.TON]
    for (const [tokenKey, meta] of Object.entries(networkTokens)) {
      const token = tokenKey as Token
      const contract = options.tokenContracts?.[token] ?? meta?.contract ?? null
      if (contract) {
        this.tokenToMaster.set(token, contract)
      }
    }
    if (options.tokenContracts) {
      for (const [tokenKey, contract] of Object.entries(options.tokenContracts)) {
        if (contract) {
          this.tokenToMaster.set(tokenKey as Token, contract)
        }
      }
    }
  }

  deriveAddress(input: DeriveAddressInput): Promise<DerivedAddress> {
    const keyPair = this.deriveKeyPair(input.seedHex, input.derivationIndex)
    const wallet = WalletContractV4.create({
      workchain: TON_WORKCHAIN,
      publicKey: keyPair.publicKey,
    })

    return Promise.resolve({
      address: wallet.address.toString({ bounceable: false, urlSafe: true, testOnly: this.testOnly }),
      derivationPath: `m/44'/607'/${input.derivationIndex}'`,
      memo: input.memo ?? null,
    })
  }

  validateAddress(address: string): boolean {
    try {
      Address.parse(address)
      return true
    } catch {
      return false
    }
  }

  async getHeight(): Promise<number> {
    const info = await this.client.getMasterchainInfo()
    return info.latestSeqno
  }

  async scanRange(fromHeight: number, toHeight: number, watchSet: WatchSet): Promise<ObservedDeposit[]> {
    if (toHeight < fromHeight || watchSet.addresses.size === 0) {
      return []
    }

    const deposits: ObservedDeposit[] = []

    for (const rawAddr of watchSet.addresses) {
      let parsedAddress: Address
      try {
        parsedAddress = Address.parse(rawAddr)
      } catch {
        continue
      }

      const txs = await this.client.getTransactions(parsedAddress, { limit: 25 })
      for (const tx of txs) {
        const inMsg = tx.inMessage
        if (!inMsg || inMsg.info.type !== "internal" || inMsg.info.bounced) {
          continue
        }

        // Verify compute phase succeeded (or skipped for simple value transfers)
        if (
          tx.description.type === "generic" &&
          tx.description.computePhase.type === "vm" &&
          !tx.description.computePhase.success
        ) {
          continue
        }

        const txHashHex = tx.hash().toString("hex")
        const from = inMsg.info.src.toString({ bounceable: false, urlSafe: true, testOnly: this.testOnly })
        const bodySlice = inMsg.body.beginParse()

        if (bodySlice.remainingBits >= 32) {
          const op = bodySlice.loadUint(32)
          if (op === JETTON_EXCESSES_OP) {
            // Gas refund returned by a Jetton wallet after an outgoing transfer; never credit as a deposit.
            continue
          }

          if (op === JETTON_TRANSFER_NOTIFICATION_OP) {
            bodySlice.loadUintBig(64) // query_id
            const jettonAmount = bodySlice.loadCoins()
            const senderAddr = bodySlice.loadAddress()
            const matchedToken = await this.matchVerifiedJettonToken(parsedAddress, inMsg.info.src)
            if (matchedToken && jettonAmount > 0n) {
              let jettonMemo: string | null = null
              try {
                if (bodySlice.remainingBits >= 1) {
                  const isRef = bodySlice.loadBit()
                  const fwdSlice = isRef ? bodySlice.loadRef().beginParse() : bodySlice
                  if (fwdSlice.remainingBits >= 32 && fwdSlice.loadUint(32) === TEXT_COMMENT_OP) {
                    jettonMemo = fwdSlice.loadStringTail().trim() || null
                  }
                }
              } catch {
                jettonMemo = null
              }

              deposits.push({
                blockchain: Blockchain.TON,
                txid: txHashHex,
                transferIndex: 1,
                token: matchedToken,
                contract: this.tokenToMaster.get(matchedToken) ?? null,
                from: senderAddr.toString({ bounceable: false, urlSafe: true, testOnly: this.testOnly }),
                to: rawAddr,
                memo: jettonMemo,
                amountMinor: jettonAmount,
                blockNumber: toHeight,
              })
            }
            continue
          }

          let memo: string | null = null
          if (op === TEXT_COMMENT_OP && bodySlice.remainingBits > 0) {
            try {
              memo = bodySlice.loadStringTail().trim() || null
            } catch {
              memo = null
            }
          }

          if (inMsg.info.value.coins > 0n) {
            deposits.push({
              blockchain: Blockchain.TON,
              txid: txHashHex,
              transferIndex: 0,
              token: Token.GRAM,
              contract: null,
              from,
              to: rawAddr,
              memo,
              amountMinor: inMsg.info.value.coins,
              blockNumber: toHeight,
            })
          }
          continue
        }

        if (inMsg.info.value.coins > 0n) {
          deposits.push({
            blockchain: Blockchain.TON,
            txid: txHashHex,
            transferIndex: 0,
            token: Token.GRAM,
            contract: null,
            from,
            to: rawAddr,
            memo: null,
            amountMinor: inMsg.info.value.coins,
            blockNumber: toHeight,
          })
        }
      }
    }

    return deposits
  }

  async checkTransaction(txid: string, meta?: unknown): Promise<TxConfirmationStatus> {
    const addressHint =
      typeof meta === "object" && meta !== null && "address" in meta && typeof meta.address === "string"
        ? meta.address
        : null

    if (!addressHint) {
      return { state: "pending", confirmations: 0, blockNumber: null }
    }

    const txs = await this.client.getTransactions(Address.parse(addressHint), { limit: 25 })
    const match = txs.find((tx) => {
      if (tx.hash().toString("hex") === txid) {
        return true
      }
      if (tx.inMessage) {
        try {
          const inMsgHash = beginCell().store(storeMessage(tx.inMessage)).endCell().hash().toString("hex")
          if (inMsgHash === txid) {
            return true
          }
        } catch {
          // Ignore malformed message cells
        }
      }
      return false
    })

    if (!match) {
      return { state: "not_found" }
    }

    if (match.description.type === "generic") {
      if (match.description.computePhase.type === "vm" && !match.description.computePhase.success) {
        return {
          state: "failed",
          reason: `TON compute phase failed (exitCode: ${match.description.computePhase.exitCode})`,
        }
      }
      if (match.description.actionPhase && !match.description.actionPhase.success) {
        return {
          state: "failed",
          reason: `TON action phase failed (resultCode: ${match.description.actionPhase.resultCode})`,
        }
      }
    }

    const isJetton = typeof meta === "object" && meta !== null && "isJetton" in meta && meta.isJetton === true
    const queryIdMeta =
      typeof meta === "object" && meta !== null && "queryId" in meta && typeof meta.queryId === "string"
        ? BigInt(meta.queryId)
        : null
    const attachedNanotons =
      typeof meta === "object" &&
      meta !== null &&
      "attachedNanotons" in meta &&
      typeof meta.attachedNanotons === "string"
        ? BigInt(meta.attachedNanotons)
        : 0n

    let actualFeeMinor = match.totalFees.coins

    // Inspect already-fetched wallet transactions (0 extra RPCs) for Jetton bounce or gas excesses refund.
    if (isJetton) {
      let excessRefund = 0n
      for (const tx of txs) {
        if (tx.lt <= match.lt) continue
        const inMsg = tx.inMessage
        if (!inMsg || inMsg.info.type !== "internal") continue

        try {
          const slice = inMsg.body.beginParse()
          if (inMsg.info.bounced && slice.remainingBits >= 64) {
            const prefix = slice.loadUint(32)
            const bouncedOp = slice.loadUint(32)
            if (prefix === BOUNCED_PREFIX_OP && bouncedOp === JETTON_TRANSFER_OP) {
              const bouncedQueryId = slice.remainingBits >= 64 ? slice.loadUintBig(64) : null
              if (queryIdMeta === null || bouncedQueryId === null || bouncedQueryId === queryIdMeta) {
                return {
                  state: "failed",
                  reason: "TON Jetton transfer bounced by sender Jetton wallet",
                }
              }
            }
          } else if (!inMsg.info.bounced && slice.remainingBits >= 96) {
            const op = slice.loadUint(32)
            const qid = slice.loadUintBig(64)
            if (op === JETTON_EXCESSES_OP && (queryIdMeta === null || qid === queryIdMeta)) {
              excessRefund += inMsg.info.value.coins
            }
          }
        } catch {
          // Ignore unparseable internal bodies
        }
      }

      if (attachedNanotons > 0n) {
        const netGas = match.totalFees.coins + attachedNanotons - excessRefund
        actualFeeMinor = netGas > match.totalFees.coins ? netGas : match.totalFees.coins
      }
    }

    const tip = await this.getHeight()
    return {
      state: "confirmed",
      confirmations: this.requiredConfirmations,
      blockNumber: tip,
      actualFeeMinor,
    }
  }

  estimateFee(request: TransferRequest): Promise<FeeEstimate> {
    const feeMinor = request.token === Token.GRAM ? DEFAULT_TON_FEE_NANOTONS : DEFAULT_JETTON_FEE_NANOTONS
    return Promise.resolve({ feeMinor, feeToken: Token.GRAM })
  }

  async buildAndSignTransfer(request: SignedTransferRequest): Promise<BuiltTransfer> {
    const keyPair = this.deriveKeyPair(request.seedHex, request.derivationIndex)
    const wallet = WalletContractV4.create({ workchain: TON_WORKCHAIN, publicKey: keyPair.publicKey })
    const contract = this.client.open(wallet)
    let seqno = 0
    try {
      const deployed = await this.client.isContractDeployed(wallet.address)
      if (deployed) {
        seqno = await contract.getSeqno()
      }
    } catch {
      seqno = 0
    }
    const senderAddress = wallet.address.toString({ bounceable: false, urlSafe: true, testOnly: this.testOnly })

    let internalMsg: ReturnType<typeof internal>
    let feeMinor: bigint

    if (request.token === Token.GRAM) {
      const body = request.memo
        ? beginCell().storeUint(TEXT_COMMENT_OP, 32).storeStringTail(request.memo).endCell()
        : undefined
      internalMsg = internal({
        to: Address.parse(request.to),
        value: request.amountMinor,
        bounce: false,
        body,
      })
      feeMinor = DEFAULT_TON_FEE_NANOTONS
    } else {
      const jettonWalletAddress = await this.resolveJettonWalletAddress(wallet.address, request.token)
      const forwardPayload = request.memo
        ? beginCell().storeUint(TEXT_COMMENT_OP, 32).storeStringTail(request.memo).endCell()
        : null

      const jettonBody = beginCell()
        .storeUint(JETTON_TRANSFER_OP, 32)
        .storeUint(BigInt(seqno), 64) // query_id
        .storeCoins(request.amountMinor)
        .storeAddress(Address.parse(request.to))
        .storeAddress(wallet.address) // response_destination for excess gas
        .storeBit(0) // custom_payload: null
        .storeCoins(1n) // forward_ton_amount: 1 nanoton for transfer_notification
        .storeBit(forwardPayload !== null)
      if (forwardPayload) {
        jettonBody.storeRef(forwardPayload)
      }

      internalMsg = internal({
        to: jettonWalletAddress,
        value: DEFAULT_JETTON_FEE_NANOTONS,
        bounce: true,
        body: jettonBody.endCell(),
      })
      feeMinor = DEFAULT_JETTON_FEE_NANOTONS
    }

    const transfer = wallet.createTransfer({
      seqno,
      secretKey: keyPair.secretKey,
      sendMode: SendMode.PAY_GAS_SEPARATELY | SendMode.IGNORE_ERRORS,
      messages: [internalMsg],
    })

    const extMsg = beginCell()
      .store(
        storeMessage(
          external({
            to: wallet.address,
            init: seqno === 0 ? wallet.init : undefined,
            body: transfer,
          }),
        ),
      )
      .endCell()

    const txid = extMsg.hash().toString("hex")
    const isJetton = request.token !== Token.GRAM
    return {
      txid,
      rawTx: extMsg.toBoc().toString("base64"),
      feeMinor,
      meta: {
        address: senderAddress,
        seqno,
        isJetton,
        ...(isJetton ? { queryId: String(seqno), attachedNanotons: DEFAULT_JETTON_FEE_NANOTONS.toString() } : {}),
      },
    }
  }

  async broadcast(rawTx: string): Promise<{ readonly txid: string }> {
    const boc = Buffer.from(rawTx, "base64")
    let txid: string
    try {
      const cells = Cell.fromBoc(boc)
      if (cells.length === 0) {
        throw new BroadcastRejectedError("TON broadcast rejected: empty BOC payload")
      }
      txid = cells[0].hash().toString("hex")
    } catch (error) {
      if (error instanceof BroadcastRejectedError) {
        throw error
      }
      throw new BroadcastRejectedError(`TON broadcast rejected: invalid BOC (${String(error)})`)
    }

    try {
      await this.client.sendFile(boc)
    } catch (error) {
      const msg = (error instanceof Error ? error.message : String(error)).toLowerCase()
      if (msg.includes("duplicate") || msg.includes("already")) {
        return { txid }
      }
      if (msg.includes("exitcode") || msg.includes("exit_code") || msg.includes("cannot apply external message")) {
        throw new BroadcastRejectedError(
          `TON sendFile rejected: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
      throw error
    }

    return { txid }
  }

  async getBalance(address: string, token: Token): Promise<bigint> {
    const owner = Address.parse(address)
    if (token === Token.GRAM) {
      return this.client.getBalance(owner)
    }

    try {
      const jettonWallet = await this.resolveJettonWalletAddress(owner, token)
      const res = await this.client.runMethod(jettonWallet, "get_wallet_data")
      return res.stack.readBigNumber()
    } catch {
      return 0n
    }
  }

  private async matchVerifiedJettonToken(owner: Address, jettonWalletSrc: Address): Promise<Token | null> {
    for (const token of this.tokenToMaster.keys()) {
      try {
        const expectedWallet = await this.resolveJettonWalletAddress(owner, token)
        if (expectedWallet.equals(jettonWalletSrc)) {
          return token
        }
      } catch {
        // Ignore unconfigured/unreachable master for this token
      }
    }
    return null
  }

  private async resolveJettonWalletAddress(owner: Address, token: Token): Promise<Address> {
    const cacheKey = `${owner.toRawString()}:${token}`
    const cached = this.jettonWalletCache.get(cacheKey)
    if (cached) {
      return cached
    }

    const masterAddr = this.tokenToMaster.get(token)
    if (!masterAddr) {
      throw new Error(`No TON Jetton master contract configured for ${token}`)
    }
    const res = await this.client.runMethod(Address.parse(masterAddr), "get_wallet_address", [
      { type: "slice", cell: beginCell().storeAddress(owner).endCell() },
    ])
    const resolved = res.stack.readAddress()
    this.jettonWalletCache.set(cacheKey, resolved)
    return resolved
  }

  private deriveKeyPair(seedHex: string, derivationIndex: number): KeyPair {
    const derived = crypto
      .createHmac("sha512", Buffer.from(seedHex, "hex"))
      .update(`ton:${derivationIndex}`)
      .digest()
      .subarray(0, 32)
    return keyPairFromSeed(Buffer.from(derived))
  }
}
