import {
  type ChainAdapter,
  ChainAdapterRegistry,
  EvmAdapter,
  MoneroAdapter,
  RippleAdapter,
  SolanaAdapter,
  TonAdapter,
  TronAdapter,
  UtxoAdapter,
} from "@chains"
import { Inject, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from "@nestjs/common"
import { Blockchain, BlockchainFamily, type BVMBlockchain, type EVMBlockchain } from "@share"
import { blockCursors } from "@share/db/schema"
import { Env } from "@share/env"
import { NeverError } from "@share/errors"
import { settingsConfig } from "../../config/settings.config"
import type { Settings } from "../../config/settings.loader"
import { DatabaseService } from "../../db/database.service"

export interface NetworkStatusItem {
  blockchain: Blockchain
  family: string
  enabled: boolean
  registered: boolean
  rpcConfigured: boolean
  rpcHeight: number | null
  lastIndexedHeight: number | null
  lag: number | null
  error: string | null
}

/**
 * Instantiates and registers enabled `ChainAdapter` implementations from `settings.networks`
 * during application startup and provides live network/indexer health snapshots.
 */
@Injectable()
export class ChainsBootstrapService implements OnApplicationBootstrap, OnModuleDestroy {
  protected readonly logger = new Logger(ChainsBootstrapService.name)
  private readonly evmAdapters: EvmAdapter[] = []

  constructor(
    protected readonly registry: ChainAdapterRegistry,
    protected readonly database: DatabaseService,
    @Inject(settingsConfig.KEY) protected readonly settings: Settings,
  ) {}

  async getNetworksStatus(): Promise<NetworkStatusItem[]> {
    const cursorRows = await this.database.db.select().from(blockCursors)
    const cursorMap = new Map<Blockchain, number>()
    for (const row of cursorRows) {
      cursorMap.set(row.blockchain, Number(row.lastIndexedHeight))
    }

    const allChains = Object.values(Blockchain)
    return Promise.all(
      allChains.map(async (blockchain): Promise<NetworkStatusItem> => {
        const netCfg = this.settings.networks[blockchain]
        const adapter = this.registry.get(blockchain)
        const lastIndexedHeight = cursorMap.get(blockchain) ?? null

        let rpcHeight: number | null = null
        let error: string | null = null
        if (adapter) {
          try {
            rpcHeight = await adapter.getHeight()
          } catch (err) {
            error = err instanceof Error ? err.message : String(err)
          }
        }

        const lag = rpcHeight !== null && lastIndexedHeight !== null ? Math.max(0, rpcHeight - lastIndexedHeight) : null

        return {
          blockchain,
          family: BlockchainFamily[blockchain],
          enabled: Boolean(netCfg?.enabled),
          registered: Boolean(adapter),
          rpcConfigured: Boolean(netCfg?.rpcUrl),
          rpcHeight,
          lastIndexedHeight,
          lag,
          error,
        }
      }),
    )
  }

  private createAdapter(blockchain: Blockchain, rpcUrl: string): ChainAdapter {
    const family = BlockchainFamily[blockchain]
    switch (family) {
      case "evm": {
        const adapter = new EvmAdapter({ blockchain: blockchain as EVMBlockchain, rpcUrl })
        this.evmAdapters.push(adapter)
        return adapter
      }
      case "utxo":
        return new UtxoAdapter({ blockchain: blockchain as BVMBlockchain, rpcUrl })
      case "solana":
        return new SolanaAdapter({ rpcUrl })
      case "tron":
        return new TronAdapter({ rpcUrl })
      case "ton":
        return new TonAdapter({ rpcUrl })
      case "ripple":
        return new RippleAdapter({ rpcUrl })
      case "monero":
        return new MoneroAdapter({ walletRpcUrl: rpcUrl })
      default:
        throw new NeverError(family)
    }
  }

  onApplicationBootstrap(): void {
    if (Env.isTest()) {
      return
    }

    for (const [key, cfg] of Object.entries(this.settings.networks)) {
      if (!cfg?.enabled || !cfg.rpcUrl) continue
      const blockchain = key as Blockchain
      if (this.registry.has(blockchain)) continue

      try {
        const adapter = this.createAdapter(blockchain, cfg.rpcUrl)
        this.registry.register(adapter)
        this.logger.log(`Registered ChainAdapter for ${blockchain} (${adapter.family})`)
      } catch (error) {
        this.logger.error(
          `Failed to initialize ChainAdapter for ${blockchain}: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }
  }

  onModuleDestroy(): void {
    for (const adapter of this.evmAdapters) {
      adapter.destroy()
    }
    this.evmAdapters.length = 0
  }
}
