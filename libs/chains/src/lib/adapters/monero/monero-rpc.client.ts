import crypto from "node:crypto"
import { BroadcastRejectedError } from "../../chain-adapter.interface"

export interface MoneroRpcClientOptions {
  readonly walletRpcUrl: string
  readonly authHeader?: string
  readonly timeoutMs?: number
}

interface JsonRpcResponse<T> {
  result?: T
  error?: { code: number; message: string }
}

export interface MoneroRpcTransfer {
  readonly txid: string
  readonly address: string
  readonly amount: number | string
  readonly fee?: number | string
  readonly height: number
  readonly confirmations?: number
  readonly type: "in" | "out" | "pending" | "failed" | "pool"
  readonly subaddr_index?: { major: number; minor: number }
}

class MoneroRpcError extends Error {
  constructor(
    public readonly method: string,
    public readonly code: number,
    public readonly rpcMessage: string,
  ) {
    super(`Monero wallet RPC error (${method}): [${code}] ${rpcMessage}`)
    this.name = "MoneroRpcError"
  }
}

/**
 * Serializes a JSON-RPC payload while preserving exact `bigint` integer precision
 * (needed for Monero piconero uint64 amounts above `Number.MAX_SAFE_INTEGER`).
 */
function stringifyJsonWithBigInt(value: unknown): string {
  const placeholderPrefix = "__BIGINT_LITERAL_"
  const placeholderSuffix = "__"
  const raw = JSON.stringify(value, (_key, val: unknown) =>
    typeof val === "bigint" ? `${placeholderPrefix}${val.toString()}${placeholderSuffix}` : val,
  )
  return raw.replace(/"__BIGINT_LITERAL_(-?\d+)__"/g, "$1")
}

function parseDigestChallenge(header: string): Record<string, string> | null {
  if (!header.toLowerCase().startsWith("digest ")) {
    return null
  }
  const params: Record<string, string> = {}
  const regex = /([a-zA-Z0-9_-]+)=(?:"([^"]*)"|([^\s,]*))/g
  let match: RegExpExecArray | null = regex.exec(header.slice(7))
  while (match !== null) {
    params[match[1].toLowerCase()] = match[2] ?? match[3] ?? ""
    match = regex.exec(header.slice(7))
  }
  return params
}

function buildDigestAuthHeader(params: {
  username: string
  password: string
  method: string
  uri: string
  challenge: Record<string, string>
  nc: number
}): string {
  const realm = params.challenge.realm ?? ""
  const nonce = params.challenge.nonce ?? ""
  const opaque = params.challenge.opaque
  const qopRaw = params.challenge.qop ?? ""
  const algorithm = (params.challenge.algorithm ?? "MD5").toUpperCase()
  const hashAlgo = algorithm.startsWith("SHA-256") ? "sha256" : "md5"
  const hash = (input: string) => crypto.createHash(hashAlgo).update(input).digest("hex")

  const ha1 = hash(`${params.username}:${realm}:${params.password}`)
  const ha2 = hash(`${params.method}:${params.uri}`)
  const ncHex = params.nc.toString(16).padStart(8, "0")
  const cnonce = crypto.randomBytes(8).toString("hex")

  const qopList = qopRaw.split(",").map((s) => s.trim())
  const useAuthQop = qopList.includes("auth")
  const response = useAuthQop ? hash(`${ha1}:${nonce}:${ncHex}:${cnonce}:auth:${ha2}`) : hash(`${ha1}:${nonce}:${ha2}`)

  const parts = [
    `username="${params.username}"`,
    `realm="${realm}"`,
    `nonce="${nonce}"`,
    `uri="${params.uri}"`,
    `response="${response}"`,
  ]
  if (params.challenge.algorithm) {
    parts.push(`algorithm=${params.challenge.algorithm}`)
  }
  if (useAuthQop) {
    parts.push(`qop=auth`, `nc=${ncHex}`, `cnonce="${cnonce}"`)
  }
  if (opaque) {
    parts.push(`opaque="${opaque}"`)
  }
  return `Digest ${parts.join(", ")}`
}

/**
 * Clean, zero-hardcoded-IP JSON-RPC 2.0 client for `monero-wallet-rpc`.
 * Supports RFC 2617 Digest auth (standard for `monero-wallet-rpc --rpc-login`),
 * exact uint64 bigint serialization, and `tx_metadata` two-phase signing/relaying.
 */
export class MoneroRpcClient {
  private readonly endpoint: string
  private readonly endpointPath: string
  private readonly authHeader: string | undefined
  private readonly username: string | undefined
  private readonly password: string | undefined
  private readonly timeoutMs: number
  private digestNonceCount = 0

  constructor(options: MoneroRpcClientOptions) {
    const parsed = new URL(options.walletRpcUrl)
    const authHeader = options.authHeader
    if (!authHeader && (parsed.username || parsed.password)) {
      this.username = decodeURIComponent(parsed.username)
      this.password = decodeURIComponent(parsed.password)
      parsed.username = ""
      parsed.password = ""
    }
    this.endpoint = parsed.toString()
    this.endpointPath = `${parsed.pathname}${parsed.search}` || "/json_rpc"
    this.authHeader = authHeader
    this.timeoutMs = options.timeoutMs ?? 15_000
  }

  async getHeight(): Promise<number> {
    const res = await this.call<{ height: number }>("get_height", {})
    return res.height
  }

  async createSubaddress(accountIndex: number, label: string): Promise<{ address: string; addressIndex: number }> {
    const res = await this.call<{ address: string; address_index: number }>("create_address", {
      account_index: accountIndex,
      label,
    })
    return { address: res.address, addressIndex: res.address_index }
  }

  async getAddressByIndex(accountIndex: number, addressIndex: number): Promise<string> {
    const res = await this.call<{ addresses: Array<{ address: string; address_index: number }> }>("get_address", {
      account_index: accountIndex,
      address_index: [addressIndex],
    })
    const match = res.addresses.find((a) => a.address_index === addressIndex)
    if (!match) {
      throw new Error(`Monero subaddress (${accountIndex}, ${addressIndex}) not found`)
    }
    return match.address
  }

  async getIncomingTransfers(minHeight: number, maxHeight: number): Promise<MoneroRpcTransfer[]> {
    const res = await this.call<{ in?: MoneroRpcTransfer[] }>("get_transfers", {
      in: true,
      out: false,
      pending: false,
      failed: false,
      pool: false,
      filter_by_height: true,
      min_height: Math.max(0, minHeight - 1),
      max_height: maxHeight,
    })
    return res.in ?? []
  }

  async getTransferByTxid(txid: string): Promise<MoneroRpcTransfer | null> {
    try {
      const res = await this.call<{ transfer?: MoneroRpcTransfer }>("get_transfer_by_txid", { txid })
      return res.transfer ?? null
    } catch {
      return null
    }
  }

  async getBalance(accountIndex: number, addressIndices?: number[]): Promise<{ balance: bigint; unlocked: bigint }> {
    const res = await this.call<{ balance: number | string; unlocked_balance: number | string }>("get_balance", {
      account_index: accountIndex,
      ...(addressIndices ? { address_indices: addressIndices } : {}),
    })
    return {
      balance: BigInt(String(res.balance)),
      unlocked: BigInt(String(res.unlocked_balance)),
    }
  }

  async createSignedTransfer(params: {
    accountIndex: number
    subaddrIndices?: number[]
    destination: string
    amountMinor: bigint
  }): Promise<{ txid: string; rawTx: string; feeMinor: bigint }> {
    // `monero-wallet-rpc` `relay_tx` requires `tx_metadata` (`get_tx_metadata: true`),
    // NOT `tx_blob` (which is only for daemon `/send_raw_transaction`).
    const res = await this.call<{ tx_hash: string; tx_metadata?: string; tx_blob?: string; fee: number | string }>(
      "transfer",
      {
        account_index: params.accountIndex,
        ...(params.subaddrIndices && params.subaddrIndices.length > 0
          ? { subaddr_indices: params.subaddrIndices }
          : {}),
        destinations: [{ address: params.destination, amount: params.amountMinor }],
        do_not_relay: true,
        get_tx_metadata: true,
      },
    )
    const rawTx = res.tx_metadata
    if (!rawTx) {
      throw new Error("Monero wallet RPC `transfer` did not return `tx_metadata`")
    }
    return {
      txid: res.tx_hash,
      rawTx,
      feeMinor: BigInt(String(res.fee)),
    }
  }

  async relayTx(txMetadataHex: string, expectedTxid?: string): Promise<{ txid: string }> {
    try {
      const res = await this.call<{ tx_hash: string }>("relay_tx", { hex: txMetadataHex })
      if (!res.tx_hash) {
        throw new BroadcastRejectedError("Monero `relay_tx` returned empty tx_hash")
      }
      return { txid: res.tx_hash }
    } catch (error) {
      if (error instanceof MoneroRpcError) {
        const msg = error.rpcMessage.toLowerCase()
        if (expectedTxid && (msg.includes("already") || msg.includes("tx already in"))) {
          return { txid: expectedTxid }
        }
        if (
          msg.includes("failed to parse") ||
          msg.includes("rejected") ||
          msg.includes("double spend") ||
          msg.includes("invalid") ||
          msg.includes("not enough")
        ) {
          throw new BroadcastRejectedError(error.message, error.code)
        }
      }
      throw error
    }
  }

  private async call<T>(method: string, params: Record<string, unknown>): Promise<T> {
    const payload = stringifyJsonWithBigInt({ jsonrpc: "2.0", id: "0xpay", method, params })
    const headers: Record<string, string> = { "Content-Type": "application/json" }
    if (this.authHeader) {
      headers.Authorization = this.authHeader
    }

    let response = await fetch(this.endpoint, {
      method: "POST",
      headers,
      body: payload,
      signal: AbortSignal.timeout(this.timeoutMs),
    })

    if (response.status === 401 && !this.authHeader && (this.username !== undefined || this.password !== undefined)) {
      const wwwAuth = response.headers.get("www-authenticate") ?? ""
      const digestChallenge = parseDigestChallenge(wwwAuth)
      const retryHeaders: Record<string, string> = { "Content-Type": "application/json" }
      if (digestChallenge) {
        this.digestNonceCount += 1
        retryHeaders.Authorization = buildDigestAuthHeader({
          username: this.username ?? "",
          password: this.password ?? "",
          method: "POST",
          uri: this.endpointPath,
          challenge: digestChallenge,
          nc: this.digestNonceCount,
        })
      } else {
        const creds = `${this.username ?? ""}:${this.password ?? ""}`
        retryHeaders.Authorization = `Basic ${Buffer.from(creds, "utf8").toString("base64")}`
      }

      response = await fetch(this.endpoint, {
        method: "POST",
        headers: retryHeaders,
        body: payload,
        signal: AbortSignal.timeout(this.timeoutMs),
      })
    }

    if (!response.ok) {
      const text = await response.text().catch(() => "")
      throw new Error(`Monero wallet RPC HTTP ${response.status} (${method}): ${text.slice(0, 200)}`)
    }

    const body = (await response.json()) as JsonRpcResponse<T>
    if (body.error) {
      throw new MoneroRpcError(method, body.error.code, body.error.message)
    }
    if (body.result === undefined) {
      throw new Error(`Monero wallet RPC returned empty result for ${method}`)
    }
    return body.result
  }
}
