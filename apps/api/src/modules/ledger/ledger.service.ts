import { Injectable, Logger } from "@nestjs/common"
import { type Blockchain, type Token, TokenService } from "@share"
import { ledgerAccounts, ledgerEntries, ledgerTransactions } from "@share/db/schema"
import { LedgerAccountKind, LedgerTxType } from "@share/entities"
import { asc, eq, inArray, sql } from "drizzle-orm"
import type { AppDatabase } from "../../db/client"
import { DatabaseService } from "../../db/database.service"
import { LedgerAccountCode } from "./ledger-account-code"
import { LedgerExceptions } from "./ledger.exceptions"

export type LedgerTxExecutor = Pick<AppDatabase, "select" | "insert" | "update" | "execute">

export type LedgerAccountRecord = typeof ledgerAccounts.$inferSelect
export type LedgerTransactionRecord = typeof ledgerTransactions.$inferSelect
export type LedgerEntryRecord = typeof ledgerEntries.$inferSelect

export interface EnsureAccountInput {
  readonly code: string
  readonly kind: LedgerAccountKind
  readonly blockchain: Blockchain
  readonly token: Token
  readonly userId?: bigint | null
  readonly walletId?: bigint | null
}

export interface PostEntryInput {
  readonly accountId: string
  readonly blockchain: Blockchain
  readonly token: Token
  readonly amountMinor: bigint
}

export interface PostTransactionInput {
  readonly idempotencyKey: string
  readonly type: LedgerTxType
  readonly entries: readonly PostEntryInput[]
  readonly reversesTxId?: string | null
  readonly referenceType?: string | null
  readonly referenceId?: string | null
  readonly metadata?: Record<string, unknown>
}

export interface PostTransactionResult {
  readonly transaction: LedgerTransactionRecord
  readonly entries: LedgerEntryRecord[]
  readonly idempotentHit: boolean
}

export interface LedgerIntegrityReport {
  readonly ok: boolean
  readonly unbalancedTransactions: Array<{ txId: string; blockchain: string; token: string; sumMinor: string }>
  readonly balanceMismatches: Array<{ accountId: string; code: string; cachedMinor: string; computedMinor: string }>
  readonly negativeViolations: Array<{ accountId: string; code: string; balanceMinor: string }>
}

/**
 * Pure validation of double-entry balance invariants before touching PostgreSQL.
 * Guarantees at least 2 non-zero entries and exact zero-sum per (blockchain, token).
 */
export function assertBalancedEntries(entries: readonly PostEntryInput[]): void {
  if (entries.length < 2) {
    throw new LedgerExceptions.EmptyTransaction("Ledger transaction must have at least two entries")
  }

  const assetSums = new Map<string, { blockchain: Blockchain; token: Token; sum: bigint }>()

  for (const entry of entries) {
    if (entry.amountMinor === 0n) {
      throw new LedgerExceptions.ZeroAmountEntry("Ledger entry amountMinor must be non-zero")
    }

    const key = `${entry.blockchain}:${entry.token}`
    const current = assetSums.get(key)
    if (current) {
      current.sum += entry.amountMinor
    } else {
      assetSums.set(key, { blockchain: entry.blockchain, token: entry.token, sum: entry.amountMinor })
    }
  }

  for (const { blockchain, token, sum } of assetSums.values()) {
    if (sum !== 0n) {
      throw new LedgerExceptions.UnbalancedTransaction("Ledger entries must sum to zero per asset", {
        meta: {
          blockchain,
          token,
          sumMinor: sum.toString(),
        },
      })
    }
  }
}

@Injectable()
export class LedgerService {
  protected readonly logger = new Logger(LedgerService.name)

  constructor(protected readonly database: DatabaseService) {}

  /** Race-safe idempotent creation/lookup of a ledger account by canonical code. */
  async ensureAccount(executor: LedgerTxExecutor, input: EnsureAccountInput): Promise<LedgerAccountRecord> {
    const allowNegative = LedgerAccountCode.isNegativeAllowed(input.kind)

    await executor
      .insert(ledgerAccounts)
      .values({
        code: input.code,
        kind: input.kind,
        blockchain: input.blockchain,
        token: input.token,
        userId: input.userId ?? null,
        walletId: input.walletId ?? null,
        allowNegative,
      })
      .onConflictDoNothing({ target: ledgerAccounts.code })

    const [account] = await executor.select().from(ledgerAccounts).where(eq(ledgerAccounts.code, input.code)).limit(1)

    if (!account) {
      throw new LedgerExceptions.AccountNotFound("Ledger account could not be loaded after ensure", {
        meta: { accountIds: [input.code] },
      })
    }

    return account
  }

  /** Reads the current minor-unit balance for a wallet deposit account (returns 0n if not yet created). */
  async getWalletBalanceMinor(
    executor: LedgerTxExecutor,
    params: { walletId: bigint; blockchain: Blockchain; token: Token },
  ): Promise<bigint> {
    const code = LedgerAccountCode.walletDeposit(params.walletId, params.blockchain, params.token)
    const [account] = await executor
      .select({ balanceMinor: ledgerAccounts.balanceMinor })
      .from(ledgerAccounts)
      .where(eq(ledgerAccounts.code, code))
      .limit(1)

    return account ? BigInt(account.balanceMinor) : 0n
  }

  /**
   * Posts an immutable, balanced double-entry transaction inside an existing Drizzle transaction.
   * Locks involved accounts in deterministic `id ASC` order to prevent deadlocks under concurrent load.
   */
  async post(tx: LedgerTxExecutor, input: PostTransactionInput): Promise<PostTransactionResult> {
    assertBalancedEntries(input.entries)

    const existing = await this.findByIdempotencyKey(tx, input.idempotencyKey)
    if (existing) {
      if (existing.transaction.type !== input.type) {
        throw new LedgerExceptions.IdempotencyConflict("Idempotency key already used with a different type", {
          meta: {
            idempotencyKey: input.idempotencyKey,
            existingType: existing.transaction.type,
            requestedType: input.type,
          },
        })
      }
      return { ...existing, idempotentHit: true }
    }

    // Insert transaction header first with ON CONFLICT DO NOTHING so concurrent calls
    // with the exact same idempotencyKey serialize safely on the unique index.
    const [insertedTx] = await tx
      .insert(ledgerTransactions)
      .values({
        idempotencyKey: input.idempotencyKey,
        type: input.type,
        reversesTxId: input.reversesTxId ?? null,
        referenceType: input.referenceType ?? null,
        referenceId: input.referenceId ?? null,
        metadata: input.metadata ?? {},
      })
      .onConflictDoNothing({ target: ledgerTransactions.idempotencyKey })
      .returning()

    if (!insertedTx) {
      const winner = await this.findByIdempotencyKey(tx, input.idempotencyKey)
      if (!winner) {
        throw new LedgerExceptions.TransactionNotFound("Ledger transaction not found after idempotency conflict", {
          meta: { txId: input.idempotencyKey },
        })
      }
      if (winner.transaction.type !== input.type) {
        throw new LedgerExceptions.IdempotencyConflict("Idempotency key already used with a different type", {
          meta: {
            idempotencyKey: input.idempotencyKey,
            existingType: winner.transaction.type,
            requestedType: input.type,
          },
        })
      }
      return { ...winner, idempotentHit: true }
    }

    const uniqueAccountIds = [...new Set(input.entries.map((entry) => entry.accountId))].sort()

    // Lock all involved accounts in deterministic ascending ID order to avoid deadlocks.
    const lockedAccounts = await tx
      .select()
      .from(ledgerAccounts)
      .where(inArray(ledgerAccounts.id, uniqueAccountIds))
      .orderBy(asc(ledgerAccounts.id))
      .for("update")

    if (lockedAccounts.length !== uniqueAccountIds.length) {
      const foundIds = new Set(lockedAccounts.map((a) => a.id))
      const missing = uniqueAccountIds.filter((id) => !foundIds.has(id))
      throw new LedgerExceptions.AccountNotFound("One or more ledger accounts were not found", {
        meta: { accountIds: missing },
      })
    }

    const accountMap = new Map<string, LedgerAccountRecord>(lockedAccounts.map((a) => [a.id, a]))
    const runningBalances = new Map<string, bigint>(lockedAccounts.map((a) => [a.id, BigInt(a.balanceMinor)]))

    const entriesToInsert: Array<typeof ledgerEntries.$inferInsert> = []

    for (const entry of input.entries) {
      const account = accountMap.get(entry.accountId)!
      if (account.blockchain !== entry.blockchain || account.token !== entry.token) {
        throw new LedgerExceptions.AssetMismatch("Ledger entry asset does not match account asset", {
          meta: {
            accountId: account.id,
            expected: `${account.blockchain}:${account.token}`,
            actual: `${entry.blockchain}:${entry.token}`,
          },
        })
      }

      const currentBalance = runningBalances.get(account.id)!
      const nextBalance = currentBalance + entry.amountMinor

      if (!account.allowNegative && nextBalance < 0n) {
        throw new LedgerExceptions.InsufficientBalance("Insufficient ledger account balance", {
          meta: {
            accountId: account.id,
            code: account.code,
            availableMinor: currentBalance.toString(),
            deltaMinor: entry.amountMinor.toString(),
          },
        })
      }

      runningBalances.set(account.id, nextBalance)
      entriesToInsert.push({
        txId: insertedTx.id,
        accountId: account.id,
        blockchain: entry.blockchain,
        token: entry.token,
        amountMinor: entry.amountMinor.toString(),
        balanceAfterMinor: nextBalance.toString(),
      })
    }

    for (const accountId of uniqueAccountIds) {
      const nextBalance = runningBalances.get(accountId)!
      await tx
        .update(ledgerAccounts)
        .set({
          balanceMinor: nextBalance.toString(),
          version: sql`${ledgerAccounts.version} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(ledgerAccounts.id, accountId))
    }

    const insertedEntries = await tx.insert(ledgerEntries).values(entriesToInsert).returning()

    return {
      transaction: insertedTx,
      entries: insertedEntries,
      idempotentHit: false,
    }
  }

  /** Convenience wrapper that opens a dedicated Drizzle transaction and posts the entries. */
  async postInNewTransaction(input: PostTransactionInput): Promise<PostTransactionResult> {
    return this.database.db.transaction((tx) => this.post(tx, input))
  }

  /**
   * Reverses a previously posted transaction exactly once by posting negated entries.
   * Safe against concurrent reversal attempts via row-locking the original transaction header.
   */
  async reverse(
    tx: LedgerTxExecutor,
    params: {
      originalTxId: string
      idempotencyKey: string
      type: LedgerTxType
      referenceType?: string | null
      referenceId?: string | null
      metadata?: Record<string, unknown>
    },
  ): Promise<PostTransactionResult> {
    const existingByKey = await this.findByIdempotencyKey(tx, params.idempotencyKey)
    if (existingByKey) {
      if (existingByKey.transaction.type !== params.type) {
        throw new LedgerExceptions.IdempotencyConflict("Idempotency key already used with a different type", {
          meta: {
            idempotencyKey: params.idempotencyKey,
            existingType: existingByKey.transaction.type,
            requestedType: params.type,
          },
        })
      }
      return { ...existingByKey, idempotentHit: true }
    }

    const [originalTx] = await tx
      .select()
      .from(ledgerTransactions)
      .where(eq(ledgerTransactions.id, params.originalTxId))
      .for("update")
      .limit(1)

    if (!originalTx) {
      throw new LedgerExceptions.TransactionNotFound("Ledger transaction not found", {
        meta: { txId: params.originalTxId },
      })
    }

    const [existingReversal] = await tx
      .select()
      .from(ledgerTransactions)
      .where(eq(ledgerTransactions.reversesTxId, params.originalTxId))
      .limit(1)

    if (existingReversal) {
      throw new LedgerExceptions.AlreadyReversed("Ledger transaction has already been reversed", {
        meta: {
          originalTxId: params.originalTxId,
          reversalTxId: existingReversal.id,
        },
      })
    }

    const originalEntries = await tx.select().from(ledgerEntries).where(eq(ledgerEntries.txId, params.originalTxId))

    const negatedEntries: PostEntryInput[] = originalEntries.map((entry) => ({
      accountId: entry.accountId,
      blockchain: entry.blockchain,
      token: entry.token,
      amountMinor: -BigInt(entry.amountMinor),
    }))

    return this.post(tx, {
      idempotencyKey: params.idempotencyKey,
      type: params.type,
      reversesTxId: params.originalTxId,
      referenceType: params.referenceType ?? originalTx.referenceType,
      referenceId: params.referenceId ?? originalTx.referenceId,
      metadata: params.metadata ?? {},
      entries: negatedEntries,
    })
  }

  /** Credits a confirmed on-chain deposit: external:onchain -> wallet:deposit. */
  async recordDepositConfirmation(
    tx: LedgerTxExecutor,
    params: {
      depositId: string
      walletId: bigint
      userId: bigint | null
      blockchain: Blockchain
      token: Token
      amountMinor: bigint
      txid: string
    },
  ): Promise<PostTransactionResult> {
    const externalAccount = await this.ensureAccount(tx, {
      code: LedgerAccountCode.external(params.blockchain, params.token),
      kind: LedgerAccountKind.External,
      blockchain: params.blockchain,
      token: params.token,
    })
    const depositAccount = await this.ensureAccount(tx, {
      code: LedgerAccountCode.walletDeposit(params.walletId, params.blockchain, params.token),
      kind: LedgerAccountKind.WalletDeposit,
      blockchain: params.blockchain,
      token: params.token,
      userId: params.userId,
      walletId: params.walletId,
    })

    return this.post(tx, {
      idempotencyKey: `deposit:confirm:${params.depositId}`,
      type: LedgerTxType.DepositConfirm,
      referenceType: "deposit",
      referenceId: params.depositId,
      metadata: { txid: params.txid },
      entries: [
        {
          accountId: externalAccount.id,
          blockchain: params.blockchain,
          token: params.token,
          amountMinor: -params.amountMinor,
        },
        {
          accountId: depositAccount.id,
          blockchain: params.blockchain,
          token: params.token,
          amountMinor: params.amountMinor,
        },
      ],
    })
  }

  /** Reverses a previously confirmed deposit on blockchain reorganization (exactly once). */
  async recordDepositReorg(
    tx: LedgerTxExecutor,
    params: { depositId: string; originalTxId: string },
  ): Promise<PostTransactionResult> {
    return this.reverse(tx, {
      originalTxId: params.originalTxId,
      idempotencyKey: `deposit:reorg:${params.depositId}`,
      type: LedgerTxType.DepositReorg,
      referenceType: "deposit",
      referenceId: params.depositId,
    })
  }

  /** Reserves wallet balance for an outgoing sweep (forwarding/withdrawal) into `clearing:sweep`. */
  async reserveSweep(
    tx: LedgerTxExecutor,
    params: {
      transferId: string
      walletId: bigint
      userId: bigint
      blockchain: Blockchain
      token: Token
      amountMinor: bigint
      estimatedFeeMinor: bigint
    },
  ): Promise<PostTransactionResult> {
    const nativeToken = TokenService.getNativeToken(params.blockchain)
    const isNative = nativeToken === params.token

    const tokenWallet = await this.ensureAccount(tx, {
      code: LedgerAccountCode.walletDeposit(params.walletId, params.blockchain, params.token),
      kind: LedgerAccountKind.WalletDeposit,
      blockchain: params.blockchain,
      token: params.token,
      userId: params.userId,
      walletId: params.walletId,
    })
    const tokenClearing = await this.ensureAccount(tx, {
      code: LedgerAccountCode.clearingSweep(params.blockchain, params.token),
      kind: LedgerAccountKind.ClearingSweep,
      blockchain: params.blockchain,
      token: params.token,
    })

    const entries: PostEntryInput[] = []

    if (isNative) {
      const totalMinor = params.amountMinor + params.estimatedFeeMinor
      entries.push(
        { accountId: tokenWallet.id, blockchain: params.blockchain, token: params.token, amountMinor: -totalMinor },
        { accountId: tokenClearing.id, blockchain: params.blockchain, token: params.token, amountMinor: totalMinor },
      )
    } else {
      entries.push(
        {
          accountId: tokenWallet.id,
          blockchain: params.blockchain,
          token: params.token,
          amountMinor: -params.amountMinor,
        },
        {
          accountId: tokenClearing.id,
          blockchain: params.blockchain,
          token: params.token,
          amountMinor: params.amountMinor,
        },
      )
      if (params.estimatedFeeMinor > 0n) {
        const feeWallet = await this.ensureAccount(tx, {
          code: LedgerAccountCode.walletDeposit(params.walletId, params.blockchain, nativeToken),
          kind: LedgerAccountKind.WalletDeposit,
          blockchain: params.blockchain,
          token: nativeToken,
          userId: params.userId,
          walletId: params.walletId,
        })
        const feeClearing = await this.ensureAccount(tx, {
          code: LedgerAccountCode.clearingSweep(params.blockchain, nativeToken),
          kind: LedgerAccountKind.ClearingSweep,
          blockchain: params.blockchain,
          token: nativeToken,
        })
        entries.push(
          {
            accountId: feeWallet.id,
            blockchain: params.blockchain,
            token: nativeToken,
            amountMinor: -params.estimatedFeeMinor,
          },
          {
            accountId: feeClearing.id,
            blockchain: params.blockchain,
            token: nativeToken,
            amountMinor: params.estimatedFeeMinor,
          },
        )
      }
    }

    return this.post(tx, {
      idempotencyKey: `sweep:reserve:${params.transferId}`,
      type: LedgerTxType.SweepReserve,
      referenceType: "withdrawal_transfer",
      referenceId: params.transferId,
      entries,
    })
  }

  /**
   * Reserves multiple UTXO source wallets into `clearing:sweep` in one atomic double-entry transaction
   * for a single consolidated on-chain sweep transaction.
   */
  async reserveConsolidatedSweep(
    tx: LedgerTxExecutor,
    params: {
      transferId: string
      userId: bigint
      blockchain: Blockchain
      token: Token
      allocations: ReadonlyArray<{
        walletId: bigint
        amountMinor: bigint
        estimatedFeeMinor: bigint
      }>
    },
  ): Promise<PostTransactionResult> {
    const tokenClearing = await this.ensureAccount(tx, {
      code: LedgerAccountCode.clearingSweep(params.blockchain, params.token),
      kind: LedgerAccountKind.ClearingSweep,
      blockchain: params.blockchain,
      token: params.token,
    })

    const entries: PostEntryInput[] = []
    let totalClearing = 0n

    for (const alloc of params.allocations) {
      const totalWalletDebit = alloc.amountMinor + alloc.estimatedFeeMinor
      if (totalWalletDebit <= 0n) continue

      const walletAccount = await this.ensureAccount(tx, {
        code: LedgerAccountCode.walletDeposit(alloc.walletId, params.blockchain, params.token),
        kind: LedgerAccountKind.WalletDeposit,
        blockchain: params.blockchain,
        token: params.token,
        userId: params.userId,
        walletId: alloc.walletId,
      })
      entries.push({
        accountId: walletAccount.id,
        blockchain: params.blockchain,
        token: params.token,
        amountMinor: -totalWalletDebit,
      })
      totalClearing += totalWalletDebit
    }

    entries.push({
      accountId: tokenClearing.id,
      blockchain: params.blockchain,
      token: params.token,
      amountMinor: totalClearing,
    })

    return this.post(tx, {
      idempotencyKey: `sweep:reserve:${params.transferId}`,
      type: LedgerTxType.SweepReserve,
      referenceType: "withdrawal_transfer",
      referenceId: params.transferId,
      metadata: {
        consolidatedWalletCount: params.allocations.length,
      },
      entries,
    })
  }

  /** Settles a confirmed sweep from `clearing:sweep` to `external:onchain`, `expense:network_fee`, and fee refund. */
  async settleSweep(
    tx: LedgerTxExecutor,
    params: {
      transferId: string
      walletId: bigint
      userId: bigint
      blockchain: Blockchain
      token: Token
      amountMinor: bigint
      estimatedFeeMinor: bigint
      actualFeeMinor: bigint
      txid: string
    },
  ): Promise<PostTransactionResult> {
    if (params.actualFeeMinor < 0n || params.actualFeeMinor > params.estimatedFeeMinor) {
      throw new LedgerExceptions.InvalidFeeSettlement("Actual network fee cannot exceed reserved fee or be negative", {
        meta: {
          estimatedFeeMinor: params.estimatedFeeMinor.toString(),
          actualFeeMinor: params.actualFeeMinor.toString(),
        },
      })
    }

    const nativeToken = TokenService.getNativeToken(params.blockchain)
    const feeRefundMinor = params.estimatedFeeMinor - params.actualFeeMinor

    const tokenClearing = await this.ensureAccount(tx, {
      code: LedgerAccountCode.clearingSweep(params.blockchain, params.token),
      kind: LedgerAccountKind.ClearingSweep,
      blockchain: params.blockchain,
      token: params.token,
    })
    const externalToken = await this.ensureAccount(tx, {
      code: LedgerAccountCode.external(params.blockchain, params.token),
      kind: LedgerAccountKind.External,
      blockchain: params.blockchain,
      token: params.token,
    })

    const entries: PostEntryInput[] = [
      {
        accountId: tokenClearing.id,
        blockchain: params.blockchain,
        token: params.token,
        amountMinor: -params.amountMinor,
      },
      {
        accountId: externalToken.id,
        blockchain: params.blockchain,
        token: params.token,
        amountMinor: params.amountMinor,
      },
    ]

    if (params.estimatedFeeMinor > 0n) {
      const feeClearing = await this.ensureAccount(tx, {
        code: LedgerAccountCode.clearingSweep(params.blockchain, nativeToken),
        kind: LedgerAccountKind.ClearingSweep,
        blockchain: params.blockchain,
        token: nativeToken,
      })

      if (params.actualFeeMinor > 0n) {
        const feeExpense = await this.ensureAccount(tx, {
          code: LedgerAccountCode.expenseNetworkFee(params.blockchain, nativeToken),
          kind: LedgerAccountKind.ExpenseNetworkFee,
          blockchain: params.blockchain,
          token: nativeToken,
        })
        entries.push(
          {
            accountId: feeClearing.id,
            blockchain: params.blockchain,
            token: nativeToken,
            amountMinor: -params.actualFeeMinor,
          },
          {
            accountId: feeExpense.id,
            blockchain: params.blockchain,
            token: nativeToken,
            amountMinor: params.actualFeeMinor,
          },
        )
      }

      if (feeRefundMinor > 0n) {
        const feeWallet = await this.ensureAccount(tx, {
          code: LedgerAccountCode.walletDeposit(params.walletId, params.blockchain, nativeToken),
          kind: LedgerAccountKind.WalletDeposit,
          blockchain: params.blockchain,
          token: nativeToken,
          userId: params.userId,
          walletId: params.walletId,
        })
        entries.push(
          {
            accountId: feeClearing.id,
            blockchain: params.blockchain,
            token: nativeToken,
            amountMinor: -feeRefundMinor,
          },
          {
            accountId: feeWallet.id,
            blockchain: params.blockchain,
            token: nativeToken,
            amountMinor: feeRefundMinor,
          },
        )
      }
    }

    return this.post(tx, {
      idempotencyKey: `sweep:settle:${params.transferId}`,
      type: LedgerTxType.SweepSettle,
      referenceType: "withdrawal_transfer",
      referenceId: params.transferId,
      metadata: {
        txid: params.txid,
        actualFeeMinor: params.actualFeeMinor.toString(),
        feeRefundMinor: feeRefundMinor.toString(),
      },
      entries,
    })
  }

  /** Releases a sweep reservation back to the deposit wallet if the sweep transaction fails/reverts. */
  async releaseSweep(tx: LedgerTxExecutor, params: { transferId: string }): Promise<PostTransactionResult | null> {
    const reserveTx = await this.findByIdempotencyKey(tx, `sweep:reserve:${params.transferId}`)
    if (!reserveTx) {
      return null
    }
    return this.reverse(tx, {
      originalTxId: reserveTx.transaction.id,
      idempotencyKey: `sweep:release:${params.transferId}`,
      type: LedgerTxType.SweepRelease,
      referenceType: "withdrawal_transfer",
      referenceId: params.transferId,
    })
  }

  /**
   * Reserves native gas (`amountMinor + estimatedFeeMinor`) from `mainWallet` into `clearing:energy`
   * when an energy funding transfer is planned, preventing over-commitment under concurrent plans.
   */
  async reserveEnergyFunding(
    tx: LedgerTxExecutor,
    params: {
      transferId: string
      mainWalletId: bigint
      userId: bigint
      blockchain: Blockchain
      amountMinor: bigint
      estimatedFeeMinor: bigint
    },
  ): Promise<PostTransactionResult> {
    const nativeToken = TokenService.getNativeToken(params.blockchain)
    const totalMinor = params.amountMinor + params.estimatedFeeMinor

    const mainAccount = await this.ensureAccount(tx, {
      code: LedgerAccountCode.walletDeposit(params.mainWalletId, params.blockchain, nativeToken),
      kind: LedgerAccountKind.WalletDeposit,
      blockchain: params.blockchain,
      token: nativeToken,
      userId: params.userId,
      walletId: params.mainWalletId,
    })
    const energyClearing = await this.ensureAccount(tx, {
      code: LedgerAccountCode.clearingEnergy(params.blockchain, nativeToken),
      kind: LedgerAccountKind.ClearingEnergy,
      blockchain: params.blockchain,
      token: nativeToken,
    })

    return this.post(tx, {
      idempotencyKey: `energy:reserve:${params.transferId}`,
      type: LedgerTxType.EnergyReserve,
      referenceType: "energy_funding_transfer",
      referenceId: params.transferId,
      metadata: {
        mainWalletId: params.mainWalletId.toString(),
        amountMinor: params.amountMinor.toString(),
        estimatedFeeMinor: params.estimatedFeeMinor.toString(),
      },
      entries: [
        {
          accountId: mainAccount.id,
          blockchain: params.blockchain,
          token: nativeToken,
          amountMinor: -totalMinor,
        },
        {
          accountId: energyClearing.id,
          blockchain: params.blockchain,
          token: nativeToken,
          amountMinor: totalMinor,
        },
      ],
    })
  }

  /**
   * Settles a confirmed energy funding transfer from `clearing:energy`:
   * - Credits `targetWallet` with `amountMinor`
   * - Expenses `actualFeeMinor` to `expense:network_fee`
   * - Refunds unused gas fee buffer (`estimatedFeeMinor - actualFeeMinor`) back to `mainWallet`
   *   (or debits any overrun delta from `mainWallet` if actual gas exceeded the reserve).
   */
  async settleEnergyFunding(
    tx: LedgerTxExecutor,
    params: {
      transferId: string
      mainWalletId: bigint
      targetWalletId: bigint
      userId: bigint
      blockchain: Blockchain
      amountMinor: bigint
      estimatedFeeMinor: bigint
      actualFeeMinor: bigint
      txid: string
    },
  ): Promise<PostTransactionResult> {
    if (params.amountMinor <= 0n || params.actualFeeMinor < 0n) {
      throw new LedgerExceptions.InvalidFeeSettlement("Invalid energy funding settlement amounts", {
        meta: {
          estimatedFeeMinor: params.estimatedFeeMinor.toString(),
          actualFeeMinor: params.actualFeeMinor.toString(),
        },
      })
    }

    const nativeToken = TokenService.getNativeToken(params.blockchain)
    const reservedTotal = params.amountMinor + params.estimatedFeeMinor

    const energyClearing = await this.ensureAccount(tx, {
      code: LedgerAccountCode.clearingEnergy(params.blockchain, nativeToken),
      kind: LedgerAccountKind.ClearingEnergy,
      blockchain: params.blockchain,
      token: nativeToken,
    })
    const targetAccount = await this.ensureAccount(tx, {
      code: LedgerAccountCode.walletDeposit(params.targetWalletId, params.blockchain, nativeToken),
      kind: LedgerAccountKind.WalletDeposit,
      blockchain: params.blockchain,
      token: nativeToken,
      userId: params.userId,
      walletId: params.targetWalletId,
    })

    const entries: PostEntryInput[] = [
      {
        accountId: energyClearing.id,
        blockchain: params.blockchain,
        token: nativeToken,
        amountMinor: -reservedTotal,
      },
      {
        accountId: targetAccount.id,
        blockchain: params.blockchain,
        token: nativeToken,
        amountMinor: params.amountMinor,
      },
    ]

    if (params.actualFeeMinor > 0n) {
      const feeExpense = await this.ensureAccount(tx, {
        code: LedgerAccountCode.expenseNetworkFee(params.blockchain, nativeToken),
        kind: LedgerAccountKind.ExpenseNetworkFee,
        blockchain: params.blockchain,
        token: nativeToken,
      })
      entries.push({
        accountId: feeExpense.id,
        blockchain: params.blockchain,
        token: nativeToken,
        amountMinor: params.actualFeeMinor,
      })
    }

    const feeDiff = params.estimatedFeeMinor - params.actualFeeMinor
    if (feeDiff !== 0n) {
      const mainAccount = await this.ensureAccount(tx, {
        code: LedgerAccountCode.walletDeposit(params.mainWalletId, params.blockchain, nativeToken),
        kind: LedgerAccountKind.WalletDeposit,
        blockchain: params.blockchain,
        token: nativeToken,
        userId: params.userId,
        walletId: params.mainWalletId,
      })
      entries.push({
        accountId: mainAccount.id,
        blockchain: params.blockchain,
        token: nativeToken,
        amountMinor: feeDiff, // positive = refund unused fee buffer; negative = absorb gas overrun
      })
    }

    return this.post(tx, {
      idempotencyKey: `energy:settle:${params.transferId}`,
      type: LedgerTxType.EnergySettle,
      referenceType: "energy_funding_transfer",
      referenceId: params.transferId,
      metadata: {
        txid: params.txid,
        mainWalletId: params.mainWalletId.toString(),
        targetWalletId: params.targetWalletId.toString(),
        actualFeeMinor: params.actualFeeMinor.toString(),
        feeRefundMinor: feeDiff > 0n ? feeDiff.toString() : "0",
      },
      entries,
    })
  }

  /** Releases a planned energy funding reservation back to `mainWallet` upon failure. */
  async releaseEnergyFunding(
    tx: LedgerTxExecutor,
    params: { transferId: string },
  ): Promise<PostTransactionResult | null> {
    const reserveTx = await this.findByIdempotencyKey(tx, `energy:reserve:${params.transferId}`)
    if (!reserveTx) {
      return null
    }
    return this.reverse(tx, {
      originalTxId: reserveTx.transaction.id,
      idempotencyKey: `energy:release:${params.transferId}`,
      type: LedgerTxType.EnergyRelease,
      referenceType: "energy_funding_transfer",
      referenceId: params.transferId,
    })
  }

  /**
   * Records a confirmed native gas/energy top-up from `mainWallet` to `targetWallet`,
   * expensing the actual network fee paid on-chain.
   */
  async recordEnergyFunding(
    tx: LedgerTxExecutor,
    params: {
      transferId: string
      mainWalletId: bigint
      targetWalletId: bigint
      userId: bigint
      blockchain: Blockchain
      amountMinor: bigint
      actualFeeMinor: bigint
      txid: string
    },
  ): Promise<PostTransactionResult> {
    if (params.amountMinor <= 0n) {
      throw new LedgerExceptions.InvalidFeeSettlement("Energy funding amount must be positive", {
        meta: {
          estimatedFeeMinor: params.amountMinor.toString(),
          actualFeeMinor: params.actualFeeMinor.toString(),
        },
      })
    }
    if (params.actualFeeMinor < 0n) {
      throw new LedgerExceptions.InvalidFeeSettlement("Actual network fee cannot be negative", {
        meta: {
          estimatedFeeMinor: params.amountMinor.toString(),
          actualFeeMinor: params.actualFeeMinor.toString(),
        },
      })
    }

    const nativeToken = TokenService.getNativeToken(params.blockchain)
    const totalDebit = params.amountMinor + params.actualFeeMinor

    const mainAccount = await this.ensureAccount(tx, {
      code: LedgerAccountCode.walletDeposit(params.mainWalletId, params.blockchain, nativeToken),
      kind: LedgerAccountKind.WalletDeposit,
      blockchain: params.blockchain,
      token: nativeToken,
      userId: params.userId,
      walletId: params.mainWalletId,
    })
    const targetAccount = await this.ensureAccount(tx, {
      code: LedgerAccountCode.walletDeposit(params.targetWalletId, params.blockchain, nativeToken),
      kind: LedgerAccountKind.WalletDeposit,
      blockchain: params.blockchain,
      token: nativeToken,
      userId: params.userId,
      walletId: params.targetWalletId,
    })

    const entries: PostEntryInput[] = [
      {
        accountId: mainAccount.id,
        blockchain: params.blockchain,
        token: nativeToken,
        amountMinor: -totalDebit,
      },
      {
        accountId: targetAccount.id,
        blockchain: params.blockchain,
        token: nativeToken,
        amountMinor: params.amountMinor,
      },
    ]

    if (params.actualFeeMinor > 0n) {
      const feeExpense = await this.ensureAccount(tx, {
        code: LedgerAccountCode.expenseNetworkFee(params.blockchain, nativeToken),
        kind: LedgerAccountKind.ExpenseNetworkFee,
        blockchain: params.blockchain,
        token: nativeToken,
      })
      entries.push({
        accountId: feeExpense.id,
        blockchain: params.blockchain,
        token: nativeToken,
        amountMinor: params.actualFeeMinor,
      })
    }

    return this.post(tx, {
      idempotencyKey: `energy:fund:${params.transferId}`,
      type: LedgerTxType.EnergyFund,
      referenceType: "energy_funding_transfer",
      referenceId: params.transferId,
      metadata: {
        txid: params.txid,
        mainWalletId: params.mainWalletId.toString(),
        targetWalletId: params.targetWalletId.toString(),
        actualFeeMinor: params.actualFeeMinor.toString(),
      },
      entries,
    })
  }

  /**
   * Verifies full mathematical integrity of the double-entry ledger:
   * 1. Every ledger transaction sums to 0 per (blockchain, token).
   * 2. Every account's cached balance equals SUM(ledger_entries.amount_minor).
   * 3. No restricted account has a negative balance.
   */
  async auditIntegrity(executor: LedgerTxExecutor = this.database.db): Promise<LedgerIntegrityReport> {
    const unbalancedResult = await executor.execute(sql`
      SELECT
        tx_id AS "txId",
        blockchain,
        token,
        SUM(amount_minor)::text AS "sumMinor"
      FROM ledger_entries
      GROUP BY tx_id, blockchain, token
      HAVING SUM(amount_minor) <> 0
    `)

    const mismatchResult = await executor.execute(sql`
      SELECT
        a.id AS "accountId",
        a.code,
        a.balance_minor::text AS "cachedMinor",
        COALESCE(e.computed_minor, 0)::text AS "computedMinor"
      FROM ledger_accounts a
      LEFT JOIN (
        SELECT account_id, SUM(amount_minor) AS computed_minor
        FROM ledger_entries
        GROUP BY account_id
      ) e ON e.account_id = a.id
      WHERE a.balance_minor <> COALESCE(e.computed_minor, 0)
    `)

    const negativeResult = await executor.execute(sql`
      SELECT
        id AS "accountId",
        code,
        balance_minor::text AS "balanceMinor"
      FROM ledger_accounts
      WHERE allow_negative = FALSE AND balance_minor < 0
    `)

    const unbalancedTransactions = unbalancedResult.rows as LedgerIntegrityReport["unbalancedTransactions"]
    const balanceMismatches = mismatchResult.rows as LedgerIntegrityReport["balanceMismatches"]
    const negativeViolations = negativeResult.rows as LedgerIntegrityReport["negativeViolations"]

    return {
      ok: unbalancedTransactions.length === 0 && balanceMismatches.length === 0 && negativeViolations.length === 0,
      unbalancedTransactions,
      balanceMismatches,
      negativeViolations,
    }
  }

  private async findByIdempotencyKey(
    executor: LedgerTxExecutor,
    idempotencyKey: string,
  ): Promise<{ transaction: LedgerTransactionRecord; entries: LedgerEntryRecord[] } | null> {
    const [transaction] = await executor
      .select()
      .from(ledgerTransactions)
      .where(eq(ledgerTransactions.idempotencyKey, idempotencyKey))
      .limit(1)

    if (!transaction) {
      return null
    }

    const entries = await executor.select().from(ledgerEntries).where(eq(ledgerEntries.txId, transaction.id))

    return { transaction, entries }
  }
}
