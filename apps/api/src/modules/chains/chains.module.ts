import { ChainAdapterRegistry } from "@chains"
import { Global, Inject, Injectable, Module } from "@nestjs/common"
import { type Blockchain, BlockchainFamily } from "@share"
import crypto from "node:crypto"
import { settingsConfig } from "../../config/settings.config"
import type { Settings } from "../../config/settings.loader"

import { ChainsBootstrapService } from "./chains-bootstrap.service"

export interface AllocatedAddress {
  readonly address: string
  readonly derivationIndex: number
}

@Injectable()
export class AddressAllocatorService {
  private readonly masterSeedKey: Buffer

  constructor(
    protected readonly registry: ChainAdapterRegistry,
    @Inject(settingsConfig.KEY) settings: Settings,
  ) {
    // Use the dedicated 64-char hex wallet masterSeed (completely isolated from HTTP sessionSecret)
    // so private keys are derived deterministically in memory and never persisted to PostgreSQL.
    this.masterSeedKey = Buffer.from(settings.api.masterSeed, "hex")
  }

  /** Derives the 32-byte hex HD seed for a charge deterministically in memory (never log this value). */
  deriveChargeSeedHex(chargeId: string): string {
    return crypto.createHmac("sha256", this.masterSeedKey).update(`charge:${chargeId}`).digest("hex")
  }

  async allocate(params: {
    blockchain: Blockchain
    chargeId: string
    derivationIndex: number
    memo: bigint | null
    seedHex?: string
  }): Promise<AllocatedAddress> {
    const seedHex = params.seedHex ?? this.deriveChargeSeedHex(params.chargeId)
    const adapter = this.registry.get(params.blockchain)
    if (adapter) {
      const derived = await adapter.deriveAddress({
        seedHex,
        derivationIndex: params.derivationIndex,
        memo: params.memo !== null ? params.memo.toString() : null,
      })
      return {
        address: derived.address,
        derivationIndex: params.derivationIndex,
      }
    }

    // Deterministic address generation used when a chain RPC adapter is not enabled (e.g. contract tests).
    const digest = crypto
      .createHash("sha256")
      .update(`${params.blockchain}:${params.chargeId}:${params.derivationIndex}`)
      .digest("hex")

    const family = BlockchainFamily[params.blockchain]
    const address =
      family === "evm"
        ? `0x${digest.slice(0, 40)}`
        : family === "utxo"
          ? `bc1q${digest.slice(0, 38)}`
          : family === "tron"
            ? `T${digest.slice(0, 33)}`
            : `${params.blockchain}_${digest.slice(0, 36)}`

    return { address, derivationIndex: params.derivationIndex }
  }
}

@Global()
@Module({
  providers: [
    {
      provide: ChainAdapterRegistry,
      useFactory: () => new ChainAdapterRegistry(),
    },
    AddressAllocatorService,
    ChainsBootstrapService,
  ],
  exports: [ChainAdapterRegistry, AddressAllocatorService, ChainsBootstrapService],
})
export class ChainsModule {}
