import { Blockchain, Token } from "@share"
import { describe, expect, it } from "vitest"
import type { ChainAdapter } from "./chain-adapter.interface"
import { ChainAdapterRegistry } from "./chain-adapter.registry"

function createStubAdapter(blockchain: Blockchain): ChainAdapter {
  return {
    family: "evm",
    blockchain,
    capabilities: {
      supportsTokens: true,
      requiresMemo: false,
      requiresEnergyFunding: true,
      feeAccounting: "conservative_buffer",
    },
    deriveAddress: () => Promise.resolve({ address: "0x0", derivationPath: "m/44'/60'/0'/0/0" }),
    validateAddress: () => true,
    getHeight: () => Promise.resolve(1),
    scanRange: () => Promise.resolve([]),
    checkTransaction: () => Promise.resolve({ state: "not_found" }),
    estimateFee: () => Promise.resolve({ feeMinor: 0n, feeToken: Token.ETH }),
    buildAndSignTransfer: () => Promise.resolve({ txid: "0x1", rawTx: "0x2", feeMinor: 0n }),
    broadcast: () => Promise.resolve({ txid: "0x1" }),
    getBalance: () => Promise.resolve(0n),
  }
}

describe("ChainAdapterRegistry", () => {
  it("registers and retrieves adapters by blockchain", () => {
    const registry = new ChainAdapterRegistry()
    const eth = createStubAdapter(Blockchain.Ethereum)

    registry.register(eth)

    expect(registry.has(Blockchain.Ethereum)).toBe(true)
    expect(registry.get(Blockchain.Ethereum)).toBe(eth)
    expect(registry.getOrThrow(Blockchain.Ethereum)).toBe(eth)
    expect(registry.listEnabled()).toEqual([Blockchain.Ethereum])
  })

  it("rejects duplicate registrations and throws on missing adapter", () => {
    const registry = new ChainAdapterRegistry()
    registry.register(createStubAdapter(Blockchain.Ethereum))

    expect(() => registry.register(createStubAdapter(Blockchain.Ethereum))).toThrow(/already registered/)
    expect(() => registry.getOrThrow(Blockchain.Bitcoin)).toThrow(/No ChainAdapter registered/)
  })
})
