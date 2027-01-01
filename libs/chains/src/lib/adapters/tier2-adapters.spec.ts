import { Blockchain, Token } from "@share"
import http from "node:http"
import type { AddressInfo } from "node:net"
import { describe, expect, it } from "vitest"
import { ChainAdapterRegistry } from "../chain-adapter.registry"
import { EvmAdapter } from "./evm.adapter"
import { isValidMoneroAddress, MoneroAdapter } from "./monero"
import { RippleAdapter } from "./ripple.adapter"
import { SolanaAdapter } from "./solana.adapter"
import { TonAdapter } from "./ton.adapter"
import { TronAdapter } from "./tron.adapter"
import { UtxoAdapter } from "./utxo.adapter"

const TEST_SEED_HEX = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f"

async function withMockRpcServer(
  handler: (body: Record<string, unknown>) => Record<string, unknown>,
  fn: (url: string) => Promise<void>,
): Promise<void> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on("data", (chunk: Buffer) => chunks.push(chunk))
    req.on("end", () => {
      const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>
      const reply = handler(parsed)
      res.statusCode = 200
      res.setHeader("Content-Type", "application/json")
      res.end(JSON.stringify(reply))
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

describe("Tier 2 ChainAdapters (TON, Ripple, Monero) & full 15-chain registry", () => {
  it("derives deterministic TON WalletContractV4 addresses and validates TON addresses", async () => {
    const ton = new TonAdapter({ rpcUrl: "http://127.0.0.1:8081/jsonRPC" })
    const a0 = await ton.deriveAddress({ seedHex: TEST_SEED_HEX, derivationIndex: 0, memo: "10001" })
    const a0Again = await ton.deriveAddress({ seedHex: TEST_SEED_HEX, derivationIndex: 0, memo: "10001" })
    const a1 = await ton.deriveAddress({ seedHex: TEST_SEED_HEX, derivationIndex: 1 })

    expect(a0.address).toMatch(/^UQ[A-Za-z0-9_-]{46}$/)
    expect(a0.address).toBe(a0Again.address)
    expect(a0.memo).toBe("10001")
    expect(a1.address).not.toBe(a0.address)
    expect(ton.validateAddress(a0.address)).toBe(true)
    expect(ton.validateAddress("not-a-ton-address")).toBe(false)
  })

  it("derives Ripple addresses, enforces delivered_amount (partial payment defense), and filters DestinationTag", async () => {
    const dummyRipple = new RippleAdapter({ rpcUrl: "http://127.0.0.1:5005" })
    const derived = await dummyRipple.deriveAddress({ seedHex: TEST_SEED_HEX, derivationIndex: 0, memo: "12345" })
    expect(derived.address).toMatch(/^r[1-9A-HJ-NP-Za-km-z]{24,34}$/)
    expect(dummyRipple.validateAddress(derived.address)).toBe(true)
    expect(dummyRipple.validateAddress("0x1234")).toBe(false)

    await withMockRpcServer(
      (req) => {
        if (req.method === "ledger") {
          return {
            result: {
              status: "success",
              ledger: {
                transactions: [
                  {
                    hash: "TX_PARTIAL_OK",
                    TransactionType: "Payment",
                    Account: "rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh",
                    Destination: derived.address,
                    DestinationTag: 12345,
                    // Inflated Amount vs smaller actual delivered_amount (classic XRPL Partial Payment)
                    Amount: "999999999999",
                    metaData: {
                      TransactionResult: "tesSUCCESS",
                      delivered_amount: "5000000",
                    },
                  },
                  {
                    hash: "TX_IOU_IGNORED",
                    TransactionType: "Payment",
                    Account: "rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh",
                    Destination: derived.address,
                    DestinationTag: 12345,
                    Amount: { currency: "USD", value: "100", issuer: "rIssuer" },
                    metaData: {
                      TransactionResult: "tesSUCCESS",
                      delivered_amount: { currency: "USD", value: "100", issuer: "rIssuer" },
                    },
                  },
                ],
              },
            },
          }
        }
        return { result: { status: "success", ledger_index: 500 } }
      },
      async (url) => {
        const ripple = new RippleAdapter({ rpcUrl: url })
        const deposits = await ripple.scanRange(500, 500, {
          addresses: new Set([derived.address]),
          memos: new Set(["12345"]),
        })
        expect(deposits).toHaveLength(1)
        expect(deposits[0]).toMatchObject({
          txid: "TX_PARTIAL_OK",
          token: Token.XRP,
          amountMinor: 5_000_000n,
          memo: "12345",
        })
      },
    )
  })

  it("validates Monero addresses and executes clean monero-wallet-rpc flows without hardcoded nodes", async () => {
    const validMainnetSubaddr = `8${"1".repeat(94)}`
    expect(isValidMoneroAddress(validMainnetSubaddr, "mainnet")).toBe(true)
    expect(isValidMoneroAddress("4short", "mainnet")).toBe(false)

    await withMockRpcServer(
      (req) => {
        switch (req.method) {
          case "get_height":
            return { result: { height: 3_000_000 } }
          case "get_address":
            return { error: { code: -1, message: "not created yet" } }
          case "create_address":
            return { result: { address: validMainnetSubaddr, address_index: 3 } }
          case "get_transfers":
            return {
              result: {
                in: [
                  {
                    txid: "xmrtx1",
                    address: validMainnetSubaddr,
                    amount: "250000000000",
                    height: 3_000_000,
                    confirmations: 12,
                    type: "in",
                    subaddr_index: { major: 0, minor: 3 },
                  },
                ],
              },
            }
          case "get_transfer_by_txid":
            return {
              result: {
                transfer: {
                  txid: "xmrtx1",
                  address: validMainnetSubaddr,
                  amount: "250000000000",
                  fee: "10000000",
                  height: 3_000_000,
                  confirmations: 12,
                  type: "in",
                },
              },
            }
          default:
            return { result: {} }
        }
      },
      async (url) => {
        const monero = new MoneroAdapter({ walletRpcUrl: url, requiredConfirmations: 10 })
        const derived = await monero.deriveAddress({ seedHex: TEST_SEED_HEX, derivationIndex: 3 })
        expect(derived.address).toBe(validMainnetSubaddr)
        expect(await monero.getHeight()).toBe(3_000_000)

        const deposits = await monero.scanRange(3_000_000, 3_000_000, {
          addresses: new Set([validMainnetSubaddr]),
        })
        expect(deposits).toHaveLength(1)
        expect(deposits[0]).toMatchObject({
          blockchain: Blockchain.Monero,
          txid: "xmrtx1",
          token: Token.XMR,
          amountMinor: 250_000_000_000n,
        })

        const status = await monero.checkTransaction("xmrtx1")
        expect(status).toEqual({
          state: "confirmed",
          confirmations: 12,
          blockNumber: 3_000_000,
          actualFeeMinor: 10_000_000n,
        })
      },
    )
  })

  it("registers adapters for all 15 supported blockchains across all 7 families", () => {
    const registry = new ChainAdapterRegistry()
    const evmChains = [
      Blockchain.Ethereum,
      Blockchain.Polygon,
      Blockchain.BinanceSmartChain,
      Blockchain.Arbitrum,
      Blockchain.Base,
      Blockchain.Avalanche,
      Blockchain.Optimism,
    ] as const
    const evmAdapters = evmChains.map((blockchain) => new EvmAdapter({ blockchain, rpcUrl: "http://127.0.0.1:8545" }))
    for (const adapter of evmAdapters) {
      registry.register(adapter)
    }

    registry.register(new UtxoAdapter({ blockchain: Blockchain.Bitcoin, rpcUrl: "http://127.0.0.1:8332" }))
    registry.register(new UtxoAdapter({ blockchain: Blockchain.Litecoin, rpcUrl: "http://127.0.0.1:9332" }))
    registry.register(new UtxoAdapter({ blockchain: Blockchain.Dogecoin, rpcUrl: "http://127.0.0.1:22555" }))
    registry.register(new SolanaAdapter({ rpcUrl: "http://127.0.0.1:8899" }))
    registry.register(new TronAdapter({ rpcUrl: "http://127.0.0.1:9090" }))
    registry.register(new TonAdapter({ rpcUrl: "http://127.0.0.1:8081/jsonRPC" }))
    registry.register(new RippleAdapter({ rpcUrl: "http://127.0.0.1:5005" }))
    registry.register(new MoneroAdapter({ walletRpcUrl: "http://127.0.0.1:18082/json_rpc" }))

    expect(registry.listEnabled().sort()).toEqual(Object.values(Blockchain).sort())
    for (const adapter of evmAdapters) {
      adapter.destroy()
    }
  })
})
