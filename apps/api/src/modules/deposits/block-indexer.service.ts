import { ChainAdapterRegistry, type WatchSet } from "@chains"
import { Injectable, Logger } from "@nestjs/common"
import type { Blockchain } from "@share"
import { blockCursors, charges, chargeWallets } from "@share/db/schema"
import { and, eq, isNotNull } from "drizzle-orm"
import { DatabaseService } from "../../db/database.service"
import { DepositsService } from "./deposits.service"

export interface ScanChainResult {
  readonly blockchain: Blockchain
  readonly fromHeight: number
  readonly toHeight: number
  readonly depositsObserved: number
  readonly depositsCreated: number
}

/**
 * Lightweight cursor-based block indexer that scans only active watched wallet addresses
 * without persisting empty blocks or flooding pg-boss on high-throughput chains.
 */
@Injectable()
export class BlockIndexerService {
  protected readonly logger = new Logger(BlockIndexerService.name)

  constructor(
    protected readonly database: DatabaseService,
    protected readonly chainRegistry: ChainAdapterRegistry,
    protected readonly depositsService: DepositsService,
  ) {}

  async scanChainOnce(
    blockchain: Blockchain,
    options: { maxBlocksPerBatch?: number; startFromHeight?: number } = {},
  ): Promise<ScanChainResult | null> {
    const adapter = this.chainRegistry.getOrThrow(blockchain)
    const tip = await adapter.getHeight()
    const maxBatch = options.maxBlocksPerBatch ?? 50

    const [cursor] = await this.database.db
      .select()
      .from(blockCursors)
      .where(eq(blockCursors.blockchain, blockchain))
      .limit(1)

    let fromHeight: number
    if (cursor) {
      fromHeight = Number(cursor.lastIndexedHeight) + 1
    } else if (options.startFromHeight !== undefined) {
      fromHeight = options.startFromHeight
    } else {
      // First boot without explicit start height: initialize cursor at current tip to avoid scanning genesis.
      await this.database.db
        .insert(blockCursors)
        .values({ blockchain, lastIndexedHeight: BigInt(tip), updatedAt: new Date() })
        .onConflictDoNothing({ target: blockCursors.blockchain })
      return null
    }

    if (fromHeight > tip) {
      return null
    }

    const toHeight = Math.min(tip, fromHeight + maxBatch - 1)
    const watchSet = await this.loadWatchSet(blockchain)

    let depositsObserved = 0
    let depositsCreated = 0

    if (watchSet.addresses.size > 0) {
      const observedList = await adapter.scanRange(fromHeight, toHeight, watchSet)
      depositsObserved = observedList.length

      for (const observed of observedList) {
        const result = await this.depositsService.recordObservedDeposit(observed)
        if (result?.created) {
          depositsCreated++
        }
      }
    }

    await this.database.db
      .insert(blockCursors)
      .values({ blockchain, lastIndexedHeight: BigInt(toHeight), updatedAt: new Date() })
      .onConflictDoUpdate({
        target: blockCursors.blockchain,
        set: { lastIndexedHeight: BigInt(toHeight), updatedAt: new Date() },
      })

    return {
      blockchain,
      fromHeight,
      toHeight,
      depositsObserved,
      depositsCreated,
    }
  }

  /**
   * Manually rescans an explicit historical block range without moving `block_cursors` backwards.
   * Safe and idempotent because `DepositsService.recordObservedDeposit` deduplicates on composite identity.
   */
  async rescanRange(blockchain: Blockchain, fromHeight: number, toHeight: number): Promise<ScanChainResult> {
    const adapter = this.chainRegistry.getOrThrow(blockchain)
    const watchSet = await this.loadWatchSet(blockchain)

    let depositsObserved = 0
    let depositsCreated = 0

    if (watchSet.addresses.size > 0 && toHeight >= fromHeight) {
      const observedList = await adapter.scanRange(fromHeight, toHeight, watchSet)
      depositsObserved = observedList.length
      for (const observed of observedList) {
        const result = await this.depositsService.recordObservedDeposit(observed)
        if (result?.created) {
          depositsCreated += 1
        }
      }
    }

    return {
      blockchain,
      fromHeight,
      toHeight,
      depositsObserved,
      depositsCreated,
    }
  }

  private async loadWatchSet(blockchain: Blockchain): Promise<WatchSet> {
    const rows = await this.database.db
      .select({ address: chargeWallets.address, memo: charges.memo })
      .from(chargeWallets)
      .innerJoin(charges, eq(charges.id, chargeWallets.chargeId))
      .where(
        and(eq(chargeWallets.blockchain, blockchain), eq(chargeWallets.active, true), isNotNull(chargeWallets.address)),
      )

    const addresses = new Set<string>()
    const memos = new Set<string>()
    for (const row of rows) {
      if (row.address) {
        addresses.add(row.address)
      }
      if (row.memo !== null) {
        memos.add(row.memo.toString())
      }
    }
    return { addresses, memos }
  }
}
