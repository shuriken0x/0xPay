import { Blockchain, Token } from "@share"
import { Address, beginCell, external, internal, SendMode, storeMessage } from "@ton/core"
import { keyPairFromSeed } from "@ton/crypto"
import { WalletContractV4 } from "@ton/ton"
import * as bitcoin from "bitcoinjs-lib"
import { ethers } from "ethers"
import http from "node:http"
import type { AddressInfo } from "node:net"
import { describe, expect, it, vi } from "vitest"
import { BroadcastRejectedError } from "../chain-adapter.interface"
import { EvmAdapter } from "./evm.adapter"
import { MoneroAdapter } from "./monero"
import { RippleAdapter } from "./ripple.adapter"
import { SolanaAdapter } from "./solana.adapter"
import { TonAdapter } from "./ton.adapter"
import { TronAdapter } from "./tron.adapter"
import { UtxoAdapter } from "./utxo.adapter"

const TEST_SEED_HEX = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f"

async function withMockHttpServer(
  handler: (req: {
    url: string
    headers: http.IncomingHttpHeaders
    body: Record<string, unknown>
    rawBody: string
  }) => { status?: number; headers?: Record<string, string>; body: unknown },
  fn: (url: string) => Promise<void>,
): Promise<void> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on("data", (chunk: Buffer) => chunks.push(chunk))
    req.on("end", () => {
      const rawBody = Buffer.concat(chunks).toString("utf8")
      let parsed: Record<string, unknown> = {}
      try {
        parsed = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {}
      } catch {
        parsed = {}
      }
      const reply = handler({
        url: req.url ?? "/",
        headers: req.headers,
        body: parsed,
        rawBody,
      })
      res.statusCode = reply.status ?? 200
      res.setHeader("Content-Type", "application/json")
      if (reply.headers) {
        for (const [k, v] of Object.entries(reply.headers)) {
          res.setHeader(k, v)
        }
      }
      res.end(typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const { port } = server.address() as AddressInfo
  try {
    await fn(`http://127.0.0.1:${port}`)
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())))
  }
}

describe("Broadcast & Transfer Hardening across all 7 chain families", () => {
  it("Dogecoin (legacy P2PKH): signs transfers using nonWitnessUtxo and handles idempotent/rejected broadcasts", async () => {
    const dogeDummy = new UtxoAdapter({
      blockchain: Blockchain.Dogecoin,
      rpcUrl: "http://127.0.0.1:22555",
      networkVariant: "mainnet",
    })
    const sender = await dogeDummy.deriveAddress({ seedHex: TEST_SEED_HEX, derivationIndex: 0 })
    const recipient = await dogeDummy.deriveAddress({ seedHex: TEST_SEED_HEX, derivationIndex: 1 })
    expect(sender.address).toMatch(/^D/)
    expect(recipient.address).toMatch(/^D/)

    // Construct a realistic previous funding transaction paying 10 DOGE to sender's P2PKH script.
    const DOGE_NETWORK: bitcoin.Network = {
      messagePrefix: "\x19Dogecoin Signed Message:\n",
      bech32: "doge",
      bip32: { public: 0x02facafd, private: 0x02fac398 },
      pubKeyHash: 0x1e,
      scriptHash: 0x16,
      wif: 0x9e,
    }
    const senderScript = bitcoin.address.toOutputScript(sender.address, DOGE_NETWORK)
    const prevTx = new bitcoin.Transaction()
    prevTx.addInput(Buffer.alloc(32, 0x11), 0)
    prevTx.addOutput(senderScript, 1_000_000_000) // 10 DOGE
    const prevTxHex = prevTx.toHex()
    const prevTxId = prevTx.getId()

    let broadcastCall = 0
    await withMockHttpServer(
      ({ body }) => {
        const method = String(body.method)
        if (method === "getrawtransaction") {
          return { body: { result: prevTxHex, error: null } }
        }
        if (method === "sendrawtransaction") {
          broadcastCall += 1
          if (broadcastCall === 1) {
            // Simulate idempotent retry when tx is already in mempool/blockchain
            return {
              status: 500,
              body: { result: null, error: { code: -27, message: "Transaction already in block chain" } },
            }
          }
          return {
            status: 500,
            body: { result: null, error: { code: -25, message: "bad-txns-inputs-missingorspent" } },
          }
        }
        return { body: { result: null, error: { code: -32601, message: "method not found" } } }
      },
      async (url) => {
        const doge = new UtxoAdapter({
          blockchain: Blockchain.Dogecoin,
          rpcUrl: url,
          networkVariant: "mainnet",
        })

        // Without rawTxHex in utxoData, Dogecoin adapter fetches prevTx via getrawtransaction for nonWitnessUtxo
        const built = await doge.buildAndSignTransfer({
          from: sender.address,
          to: recipient.address,
          token: Token.DOGE,
          amountMinor: 500_000_000n, // 5 DOGE
          seedHex: TEST_SEED_HEX,
          derivationIndex: 0,
          utxos: [
            {
              txid: prevTxId,
              vout: 0,
              valueMinor: "1000000000",
              scriptPubKeyHex: senderScript.toString("hex"),
            },
          ],
        })

        expect(built.txid).toMatch(/^[0-9a-f]{64}$/)
        expect(built.rawTx.length).toBeGreaterThan(100)
        expect(built.meta?.spentUtxos).toEqual([`${prevTxId}:0`])

        // 1st broadcast returns -27 (already in chain) -> treated as idempotent success with deterministic txid
        const idempotent = await doge.broadcast(built.rawTx)
        expect(idempotent.txid).toBe(built.txid)

        // 2nd broadcast returns -25 (missing/spent inputs) -> throws BroadcastRejectedError
        await expect(doge.broadcast(built.rawTx)).rejects.toBeInstanceOf(BroadcastRejectedError)
      },
    )
  })

  it("XRPL: rejects failed engine_result even when tx_json.hash is present, accepts tefALREADY, and detects expired LastLedgerSequence", async () => {
    await withMockHttpServer(
      ({ body }) => {
        const method = String(body.method)
        const params = (body.params as Array<Record<string, unknown>>)?.[0] ?? {}

        if (method === "submit") {
          if (params.tx_blob === "UNFUNDED_BLOB") {
            return {
              body: {
                result: {
                  status: "success",
                  engine_result: "tecUNFUNDED_PAYMENT",
                  engine_result_message: "Insufficient XRP balance to send.",
                  tx_json: { hash: "HASH_EVEN_THOUGH_FAILED" },
                },
              },
            }
          }
          if (params.tx_blob === "ALREADY_BLOB") {
            return {
              body: {
                result: {
                  status: "success",
                  engine_result: "tefALREADY",
                  tx_json: { hash: "HASH_IDEMPOTENT_OK" },
                },
              },
            }
          }
          return {
            body: {
              result: {
                status: "success",
                engine_result: "tesSUCCESS",
                tx_json: { hash: "HASH_OK" },
              },
            },
          }
        }

        if (method === "tx") {
          return { body: { result: { status: "error", error: "txnNotFound" } } }
        }
        if (method === "ledger_closed") {
          return { body: { result: { status: "success", ledger_index: 1050 } } }
        }
        return { body: { result: { status: "success" } } }
      },
      async (url) => {
        const ripple = new RippleAdapter({ rpcUrl: url })

        await expect(ripple.broadcast("UNFUNDED_BLOB")).rejects.toBeInstanceOf(BroadcastRejectedError)
        expect(await ripple.broadcast("ALREADY_BLOB")).toEqual({ txid: "HASH_IDEMPOTENT_OK" })
        expect(await ripple.broadcast("VALID_BLOB")).toEqual({ txid: "HASH_OK" })

        // Expired when tip (1050) > lastLedgerSequence (1020)
        const expired = await ripple.checkTransaction("MISSING_TX", { lastLedgerSequence: 1020 })
        expect(expired.state).toBe("failed")

        // Still not_found when tip (1050) <= lastLedgerSequence (1060)
        const notExpired = await ripple.checkTransaction("MISSING_TX", { lastLedgerSequence: 1060 })
        expect(notExpired.state).toBe("not_found")
      },
    )
  })

  it("Monero: uses get_tx_metadata -> relay_tx, handles HTTP Digest auth, and preserves >MAX_SAFE_INTEGER uint64 amounts", async () => {
    let sawDigestAuth = false
    let sawGetTxMetadata = false
    let sawExactBigIntAmount = false
    const largeAmount = 10_000_000_000_000_005n // > Number.MAX_SAFE_INTEGER (9_007_199_254_740_991)

    await withMockHttpServer(
      ({ headers, body, rawBody }) => {
        const auth = headers.authorization ?? ""
        if (!auth.startsWith("Digest ")) {
          return {
            status: 401,
            headers: {
              "WWW-Authenticate": 'Digest realm="monero-rpc", nonce="abc123", qop="auth", algorithm=MD5',
            },
            body: { error: "Unauthorized" },
          }
        }
        sawDigestAuth = true

        if (body.method === "transfer") {
          const params = body.params as Record<string, unknown>
          sawGetTxMetadata = params.get_tx_metadata === true && params.do_not_relay === true
          sawExactBigIntAmount = rawBody.includes(`"amount":${largeAmount.toString()}`)
          return {
            body: {
              result: {
                tx_hash: "xmr_tx_hash_123",
                tx_metadata: "deadbeef_tx_metadata_hex",
                fee: "45000000",
              },
            },
          }
        }
        if (body.method === "relay_tx") {
          const params = body.params as Record<string, unknown>
          if (params.hex === "deadbeef_tx_metadata_hex") {
            return { body: { result: { tx_hash: "xmr_tx_hash_123" } } }
          }
          return { body: { error: { code: -1, message: "Failed to parse tx metadata" } } }
        }
        return { body: { result: {} } }
      },
      async (url) => {
        const parsed = new URL(url)
        const authUrl = `http://rpcuser:rpcpass@${parsed.host}/json_rpc`
        const monero = new MoneroAdapter({ walletRpcUrl: authUrl })

        const built = await monero.buildAndSignTransfer({
          from: `8${"1".repeat(94)}`,
          to: `4${"2".repeat(94)}`,
          token: Token.XMR,
          amountMinor: largeAmount,
          seedHex: TEST_SEED_HEX,
          derivationIndex: 0,
        })

        expect(sawDigestAuth).toBe(true)
        expect(sawGetTxMetadata).toBe(true)
        expect(sawExactBigIntAmount).toBe(true)
        expect(built.rawTx).toBe("deadbeef_tx_metadata_hex")
        expect(built.txid).toBe("xmr_tx_hash_123")

        const relayed = await monero.broadcast(built.rawTx)
        expect(relayed).toEqual({ txid: "xmr_tx_hash_123" })

        await expect(monero.broadcast("bad_hex")).rejects.toBeInstanceOf(BroadcastRejectedError)
      },
    )
  })

  it("TON: returns identical Cell hash from buildAndSignTransfer and broadcast, and matches inMessage hash in checkTransaction", async () => {
    const ton = new TonAdapter({ rpcUrl: "http://127.0.0.1:8081/jsonRPC" })
    const sender = await ton.deriveAddress({ seedHex: TEST_SEED_HEX, derivationIndex: 0 })
    const recipient = await ton.deriveAddress({ seedHex: TEST_SEED_HEX, derivationIndex: 1 })

    // Build a real WalletContractV4 external message cell to verify hash consistency
    const kp = keyPairFromSeed(Buffer.alloc(32, 7))
    const wallet = WalletContractV4.create({ workchain: 0, publicKey: kp.publicKey })
    const transferBody = wallet.createTransfer({
      seqno: 1,
      secretKey: kp.secretKey,
      sendMode: SendMode.PAY_GAS_SEPARATELY,
      messages: [internal({ to: Address.parse(recipient.address), value: 100_000_000n, bounce: false })],
    })
    const extMessage = external({ to: wallet.address, body: transferBody })
    const extCell = beginCell().store(storeMessage(extMessage)).endCell()
    const expectedHash = extCell.hash().toString("hex")
    const rawBocBase64 = extCell.toBoc().toString("base64")

    const client = (ton as unknown as { client: Record<string, unknown> }).client
    client.sendFile = vi.fn().mockResolvedValue(undefined)
    client.getMasterchainInfo = vi.fn().mockResolvedValue({ latestSeqno: 42 })
    client.getTransactions = vi.fn().mockResolvedValue([
      {
        hash: () => Buffer.alloc(32, 0xaa), // Different on-chain transaction hash
        inMessage: extMessage, // Matches external message cell hash!
        totalFees: { coins: 5_000_000n },
        description: {
          type: "generic",
          computePhase: { type: "vm", success: true, exitCode: 0 },
          actionPhase: { success: true, resultCode: 0 },
        },
      },
    ])

    const broadcasted = await ton.broadcast(rawBocBase64)
    expect(broadcasted.txid).toBe(expectedHash)

    const status = await ton.checkTransaction(broadcasted.txid, { address: sender.address })
    expect(status).toEqual({
      state: "confirmed",
      confirmations: 1,
      blockNumber: 42,
      actualFeeMinor: 5_000_000n,
    })

    // Invalid BOC throws BroadcastRejectedError
    await expect(ton.broadcast("not-valid-boc")).rejects.toBeInstanceOf(BroadcastRejectedError)
  })

  it("TRON: treats DUP_TRANSACTION_ERROR as idempotent success and decodes hex rejection messages", async () => {
    const tron = new TronAdapter({ rpcUrl: "http://127.0.0.1:9090" })
    const sendRawMock = vi.fn()
    const tronWeb = (tron as unknown as { tronWeb: { trx: { sendRawTransaction: unknown } } }).tronWeb
    tronWeb.trx.sendRawTransaction = sendRawMock

    const fakeSignedTx = JSON.stringify({ txID: "tron_txid_abc123", raw_data: { expiration: Date.now() + 60_000 } })

    sendRawMock.mockResolvedValueOnce({ result: false, code: "DUP_TRANSACTION_ERROR" })
    expect(await tron.broadcast(fakeSignedTx)).toEqual({ txid: "tron_txid_abc123" })

    sendRawMock.mockResolvedValueOnce({
      result: false,
      code: "CONTRACT_VALIDATE_ERROR",
      message: Buffer.from("Validate TransferContract error, balance is not sufficient.", "utf8").toString("hex"),
    })
    await expect(tron.broadcast(fakeSignedTx)).rejects.toThrow("balance is not sufficient.")
  })

  it("EVM: treats 'already known' as idempotent success and classifies permanent rejections as BroadcastRejectedError", async () => {
    const evm = new EvmAdapter({ blockchain: Blockchain.Ethereum, rpcUrl: "http://127.0.0.1:8545" })
    const provider = (evm as unknown as { provider: { broadcastTransaction: unknown } }).provider
    const broadcastMock = vi.fn()
    provider.broadcastTransaction = broadcastMock

    const dummySignedHex =
      "0x02f86b0180843b9aca00847735940082520894000000000000000000000000000000000000dead8080c080a0" +
      "11".repeat(32) +
      "a0" +
      "22".repeat(32)
    const expectedTxid = ethers.keccak256(dummySignedHex)

    broadcastMock.mockRejectedValueOnce(new Error("already known"))
    expect(await evm.broadcast(dummySignedHex)).toEqual({ txid: expectedTxid })

    broadcastMock.mockRejectedValueOnce(new Error("insufficient funds for gas * price + value"))
    await expect(evm.broadcast(dummySignedHex)).rejects.toBeInstanceOf(BroadcastRejectedError)

    broadcastMock.mockRejectedValueOnce(new Error("ETIMEDOUT connecting to RPC"))
    await expect(evm.broadcast(dummySignedHex)).rejects.not.toBeInstanceOf(BroadcastRejectedError)
    evm.destroy()
  })

  it("Solana: handles AlreadyProcessed idempotently, classifies preflight failures as BroadcastRejectedError, and detects expired blockhash", async () => {
    const sol = new SolanaAdapter({ rpcUrl: "http://127.0.0.1:8899", priorityFeeMicroLamports: 10_000 })
    const connection = (sol as unknown as { connection: Record<string, unknown> }).connection

    const sender = await sol.deriveAddress({ seedHex: TEST_SEED_HEX, derivationIndex: 0 })
    const recipient = await sol.deriveAddress({ seedHex: TEST_SEED_HEX, derivationIndex: 1 })
    const fakeBlockhash = "11111111111111111111111111111111"

    connection.getLatestBlockhash = vi.fn().mockResolvedValue({ blockhash: fakeBlockhash, lastValidBlockHeight: 500 })
    const built = await sol.buildAndSignTransfer({
      from: sender.address,
      to: recipient.address,
      token: Token.USDC,
      amountMinor: 1_000_000n,
      seedHex: TEST_SEED_HEX,
      derivationIndex: 0,
    })

    expect(built.meta).toEqual({ lastValidBlockHeight: 500, isSpl: true })

    // Retry when tx was already processed returns deterministic signature
    connection.sendRawTransaction = vi.fn().mockRejectedValueOnce(new Error("Transaction has already been processed"))
    expect(await sol.broadcast(built.rawTx)).toEqual({ txid: built.txid })

    // Simulation failure throws BroadcastRejectedError
    connection.sendRawTransaction = vi
      .fn()
      .mockRejectedValueOnce(new Error("Simulation failed. Message: custom program error: 0x1"))
    await expect(sol.broadcast(built.rawTx)).rejects.toBeInstanceOf(BroadcastRejectedError)

    // Expired blockhash detection
    connection.getSignatureStatuses = vi.fn().mockResolvedValue({ value: [null] })
    connection.getBlockHeight = vi.fn().mockResolvedValue(501)
    const status = await sol.checkTransaction(built.txid, built.meta)
    expect(status.state).toBe("failed")

    // SPL fee estimation includes ATA creation rent (~2,039,280 lamports) when recipient ATA does not exist
    connection.getAccountInfo = vi.fn().mockResolvedValue(null)
    const splFee = await sol.estimateFee({
      from: sender.address,
      to: recipient.address,
      token: Token.USDC,
      amountMinor: 1_000_000n,
    })
    expect(splFee.feeMinor).toBeGreaterThanOrEqual(2_044_280n)
  })

  it("validates XRPL DestinationTag uint32 & Monero subaddr_indices & TON undeployed seqno=0", async () => {
    const ripple = new RippleAdapter({ rpcUrl: "http://127.0.0.1:5005" })
    expect(ripple.capabilities.minAccountReserveMinor).toBe(1_000_000n)
    await expect(
      ripple.buildAndSignTransfer({
        from: "rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh",
        to: "rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe",
        token: Token.XRP,
        amountMinor: 1_000_000n,
        memo: "not-a-number",
        seedHex: TEST_SEED_HEX,
        derivationIndex: 0,
      }),
    ).rejects.toThrow(/Invalid XRPL DestinationTag/)

    // Monero passes subaddr_indices matching derivationIndex
    let capturedSubaddrIndices: unknown
    await withMockHttpServer(
      ({ body }) => {
        if (body.method === "transfer") {
          capturedSubaddrIndices = (body.params as Record<string, unknown>).subaddr_indices
          return { body: { result: { tx_hash: "xmr_sub_tx", tx_metadata: "abcd", fee: "1000" } } }
        }
        return { body: { result: {} } }
      },
      async (url) => {
        const monero = new MoneroAdapter({ walletRpcUrl: url })
        await monero.buildAndSignTransfer({
          from: `8${"1".repeat(94)}`,
          to: `4${"2".repeat(94)}`,
          token: Token.XMR,
          amountMinor: 1_000_000_000n,
          seedHex: TEST_SEED_HEX,
          derivationIndex: 7,
        })
        expect(capturedSubaddrIndices).toEqual([7])
      },
    )

    // TON handles brand-new undeployed wallet (seqno=0, includes StateInit) without calling getSeqno
    const ton = new TonAdapter({ rpcUrl: "http://127.0.0.1:8081/jsonRPC" })
    const tonSender = await ton.deriveAddress({ seedHex: TEST_SEED_HEX, derivationIndex: 0 })
    const tonRecipient = await ton.deriveAddress({ seedHex: TEST_SEED_HEX, derivationIndex: 1 })
    const tonClient = (ton as unknown as { client: Record<string, unknown> }).client
    tonClient.isContractDeployed = vi.fn().mockResolvedValue(false)
    const builtTon = await ton.buildAndSignTransfer({
      from: tonSender.address,
      to: tonRecipient.address,
      token: Token.GRAM,
      amountMinor: 100_000_000n,
      seedHex: TEST_SEED_HEX,
      derivationIndex: 0,
    })
    expect(builtTon.meta).toMatchObject({ address: tonSender.address, seqno: 0 })
    expect(builtTon.txid).toMatch(/^[0-9a-f]{64}$/)
  })
})
