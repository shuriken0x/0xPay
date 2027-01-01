import type { Blockchain } from "@share"
import type { ChainAdapter } from "./chain-adapter.interface"

export class ChainAdapterRegistry {
  private readonly adapters = new Map<Blockchain, ChainAdapter>()

  register(adapter: ChainAdapter): void {
    if (this.adapters.has(adapter.blockchain)) {
      throw new Error(`ChainAdapter already registered for blockchain "${adapter.blockchain}"`)
    }
    this.adapters.set(adapter.blockchain, adapter)
  }

  get(blockchain: Blockchain): ChainAdapter | undefined {
    return this.adapters.get(blockchain)
  }

  getOrThrow(blockchain: Blockchain): ChainAdapter {
    const adapter = this.adapters.get(blockchain)
    if (!adapter) {
      throw new Error(`No ChainAdapter registered for blockchain "${blockchain}"`)
    }
    return adapter
  }

  has(blockchain: Blockchain): boolean {
    return this.adapters.has(blockchain)
  }

  listEnabled(): Blockchain[] {
    return [...this.adapters.keys()]
  }
}
