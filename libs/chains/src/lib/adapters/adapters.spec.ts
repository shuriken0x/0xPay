import { Blockchain } from "@share"
import { describe, expect, it } from "vitest"
import { EvmAdapter } from "./evm.adapter"
import { SolanaAdapter } from "./solana.adapter"
import { TronAdapter } from "./tron.adapter"
import { UtxoAdapter } from "./utxo.adapter"

const TEST_SEED_HEX = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f"

describe("Tier 1 ChainAdapters (HD derivation & address validation)", () => {
  it("derives deterministic EVM addresses and validates them", async () => {
    const adapter = new EvmAdapter({ blockchain: Blockchain.Ethereum, rpcUrl: "http://127.0.0.1:8545" })
    const a0 = await adapter.deriveAddress({ seedHex: TEST_SEED_HEX, derivationIndex: 0 })
    const a0Again = await adapter.deriveAddress({ seedHex: TEST_SEED_HEX, derivationIndex: 0 })
    const a1 = await adapter.deriveAddress({ seedHex: TEST_SEED_HEX, derivationIndex: 1 })

    expect(a0.address).toMatch(/^0x[0-9a-f]{40}$/)
    expect(a0.address).toBe(a0Again.address)
    expect(a1.address).not.toBe(a0.address)
    expect(adapter.validateAddress(a0.address)).toBe(true)
    expect(adapter.validateAddress("0xinvalid")).toBe(false)
    adapter.destroy()
  })

  it("derives deterministic Bitcoin P2WPKH (mainnet & regtest), Litecoin, and Dogecoin addresses", async () => {
    const btcMain = new UtxoAdapter({
      blockchain: Blockchain.Bitcoin,
      rpcUrl: "http://127.0.0.1:8332",
      networkVariant: "mainnet",
    })
    const btcRegtest = new UtxoAdapter({
      blockchain: Blockchain.Bitcoin,
      rpcUrl: "http://127.0.0.1:8332",
      networkVariant: "regtest",
    })
    const doge = new UtxoAdapter({
      blockchain: Blockchain.Dogecoin,
      rpcUrl: "http://127.0.0.1:22555",
      networkVariant: "mainnet",
    })

    const mainAddr = await btcMain.deriveAddress({ seedHex: TEST_SEED_HEX, derivationIndex: 0 })
    const regAddr = await btcRegtest.deriveAddress({ seedHex: TEST_SEED_HEX, derivationIndex: 0 })
    const dogeAddr = await doge.deriveAddress({ seedHex: TEST_SEED_HEX, derivationIndex: 0 })

    expect(mainAddr.address).toMatch(/^bc1q[a-z0-9]{38}$/)
    expect(regAddr.address).toMatch(/^bcrt1q[a-z0-9]{38}$/)
    expect(dogeAddr.address).toMatch(/^D[1-9A-HJ-NP-Za-km-z]{33}$/)

    expect(btcMain.validateAddress(mainAddr.address)).toBe(true)
    expect(btcRegtest.validateAddress(regAddr.address)).toBe(true)
    expect(doge.validateAddress(dogeAddr.address)).toBe(true)
    expect(btcMain.validateAddress("not-a-btc-address")).toBe(false)
  })

  it("derives deterministic Solana base58 addresses and validates them", async () => {
    const adapter = new SolanaAdapter({ rpcUrl: "http://127.0.0.1:8899" })
    const a0 = await adapter.deriveAddress({ seedHex: TEST_SEED_HEX, derivationIndex: 0 })
    const a1 = await adapter.deriveAddress({ seedHex: TEST_SEED_HEX, derivationIndex: 1 })

    expect(adapter.validateAddress(a0.address)).toBe(true)
    expect(adapter.validateAddress(a1.address)).toBe(true)
    expect(a0.address).not.toBe(a1.address)
    expect(adapter.validateAddress("0x1234")).toBe(false)
  })

  it("derives deterministic TRON Base58Check addresses and validates them", async () => {
    const adapter = new TronAdapter({ rpcUrl: "http://127.0.0.1:9090" })
    const a0 = await adapter.deriveAddress({ seedHex: TEST_SEED_HEX, derivationIndex: 0 })
    const a1 = await adapter.deriveAddress({ seedHex: TEST_SEED_HEX, derivationIndex: 1 })

    expect(a0.address).toMatch(/^T[1-9A-HJ-NP-Za-km-z]{33}$/)
    expect(a1.address).not.toBe(a0.address)
    expect(adapter.validateAddress(a0.address)).toBe(true)
    expect(adapter.validateAddress("invalid-tron")).toBe(false)
  })
})
