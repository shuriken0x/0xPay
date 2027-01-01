import { ChainAdapterRegistry, type ObservedDeposit } from "@chains"
import { MQ, MQWork } from "@mq"
import { Injectable, Logger } from "@nestjs/common"
import { BlockTime, TokenService } from "@share"
import { charges, chargeWallets, deposits, ledgerTransactions } from "@share/db/schema"
import { ChargeEvent, ChargeType, DepositStatus, InvoiceEvent, WebhookType } from "@share/entities"
import { ErrorService, NeverError } from "@share/errors"
import { and, eq, sql } from "drizzle-orm"
import { fromDrizzle, type Job } from "pg-boss"
import { DatabaseService } from "../../db/database.service"
import { InvoicesService } from "../invoices/invoices.service"
import { LedgerService } from "../ledger"
import { WebhooksService } from "../webhooks"
import { DepositConfirmQueue, type DepositConfirmJobPayload } from "./deposit.queues"

const MISSING_CHECKS_BEFORE_ORPHAN = 3

export type DepositRecord = typeof deposits.$inferSelect

@Injectable()
export class DepositsService {
  protected readonly logger = new Logger(DepositsService.name)

  constructor(
    protected readonly database: DatabaseService,
    protected readonly mq: MQ,
    protected readonly chainRegistry: ChainAdapterRegistry,
    protected readonly ledgerService: LedgerService,
    protected readonly invoicesService: InvoicesService,
    protected readonly webhooksService: WebhooksService,
  ) {}

  /**
   * Persists a newly observed on-chain deposit idempotently using composite identity
   * `(blockchain, txid, walletId, token, transferIndex)` and atomically schedules confirmation checks.
   */
  async recordObservedDeposit(observed: ObservedDeposit): Promise<{ deposit: DepositRecord; created: boolean } | null> {
    const normalizedRecipient = observed.to.trim()
    const adapter = this.chainRegistry.get(observed.blockchain)
    const requiresMemo = adapter?.capabilities.requiresMemo ?? false

    let memoCondition = undefined
    if (requiresMemo) {
      if (!observed.memo || !/^\d+$/.test(observed.memo.trim())) {
        return null
      }
      memoCondition = eq(charges.memo, BigInt(observed.memo.trim()))
    }

    const [walletRow] = await this.database.db
      .select({
        wallet: chargeWallets,
        charge: charges,
      })
      .from(chargeWallets)
      .innerJoin(charges, eq(charges.id, chargeWallets.chargeId))
      .where(
        and(
          eq(chargeWallets.blockchain, observed.blockchain),
          eq(chargeWallets.active, true),
          sql`LOWER(${chargeWallets.address}) = ${normalizedRecipient.toLowerCase()}`,
          ...(memoCondition ? [memoCondition] : []),
        ),
      )
      .limit(1)

    if (!walletRow) {
      return null
    }

    const { wallet, charge } = walletRow

    return this.database.db.transaction(async (tx) => {
      const [inserted] = await tx
        .insert(deposits)
        .values({
          blockchain: observed.blockchain,
          txid: observed.txid,
          transferIndex: observed.transferIndex,
          walletId: wallet.id,
          userId: charge.userId,
          token: observed.token,
          contract: observed.contract,
          fromAddress: observed.from,
          toAddress: observed.to,
          amountMinor: observed.amountMinor.toString(),
          blockNumber: observed.blockNumber,
          status: DepositStatus.Pending,
          utxoData: observed.utxoData ? [...observed.utxoData] : null,
        })
        .onConflictDoNothing({
          target: [deposits.blockchain, deposits.txid, deposits.walletId, deposits.token, deposits.transferIndex],
        })
        .returning()

      if (!inserted) {
        const [existing] = await tx
          .select()
          .from(deposits)
          .where(
            and(
              eq(deposits.blockchain, observed.blockchain),
              eq(deposits.txid, observed.txid),
              eq(deposits.walletId, wallet.id),
              eq(deposits.token, observed.token),
              eq(deposits.transferIndex, observed.transferIndex),
            ),
          )
          .limit(1)
        return existing ? { deposit: existing, created: false } : null
      }

      if (charge.projectId) {
        const isInvoice = charge.type === ChargeType.Invoice
        await this.webhooksService.enqueueInTx(tx, {
          projectId: charge.projectId,
          type: isInvoice ? WebhookType.Invoice : WebhookType.Charge,
          event: isInvoice ? InvoiceEvent.PendingPayment : ChargeEvent.PendingPayment,
          data: this.buildPaymentWebhookData(charge, inserted),
        })
      }

      await this.mq.send(
        DepositConfirmQueue.name,
        { depositId: inserted.id, blockchain: inserted.blockchain, checkAttempt: 0 },
        {
          db: fromDrizzle(tx, sql),
          singletonKey: `deposit:confirm:${inserted.id}:0`,
        },
      )

      return { deposit: inserted, created: true }
    })
  }

  /**
   * Queries the chain adapter for a deposit's confirmation status and transitions it:
   * - `confirmed`: credits Ledger + emits confirmed webhook + settles Invoice
   * - `failed` / sustained `not_found`: marks Orphaned (+ reverses Ledger exactly once if previously confirmed)
   * - `pending`: reschedules next check in pg-boss using `startAfter`
   */
  async checkAndAdvanceDeposit(depositId: string, checkAttempt = 0): Promise<DepositStatus> {
    const [existing] = await this.database.db.select().from(deposits).where(eq(deposits.id, depositId)).limit(1)
    if (!existing) {
      return DepositStatus.Orphaned
    }
    if (existing.status === DepositStatus.Orphaned) {
      return DepositStatus.Orphaned
    }

    const adapter = this.chainRegistry.getOrThrow(existing.blockchain)
    const status = await adapter.checkTransaction(existing.txid)

    switch (status.state) {
      case "confirmed":
        return this.confirmDeposit(existing.id, status.blockNumber)

      case "failed":
        return this.orphanDeposit(existing.id, true)

      case "not_found": {
        const nextMissing = existing.missingChecks + 1
        if (existing.status === DepositStatus.Confirmed || nextMissing >= MISSING_CHECKS_BEFORE_ORPHAN) {
          return this.orphanDeposit(existing.id, true)
        }
        await this.database.db.transaction(async (tx) => {
          await tx
            .update(deposits)
            .set({ missingChecks: nextMissing, updatedAt: new Date() })
            .where(eq(deposits.id, existing.id))

          const delayMs = Math.max(2_000, BlockTime[existing.blockchain])
          await this.mq.send(
            DepositConfirmQueue.name,
            { depositId: existing.id, blockchain: existing.blockchain, checkAttempt: checkAttempt + 1 },
            {
              db: fromDrizzle(tx, sql),
              startAfter: new Date(Date.now() + delayMs),
              singletonKey: `deposit:confirm:${existing.id}:${checkAttempt + 1}`,
            },
          )
        })
        return existing.status
      }

      case "pending": {
        await this.database.db.transaction(async (tx) => {
          if (status.blockNumber !== null && status.blockNumber !== existing.blockNumber) {
            await tx
              .update(deposits)
              .set({ blockNumber: status.blockNumber, missingChecks: 0, updatedAt: new Date() })
              .where(eq(deposits.id, existing.id))
          }
          const delayMs = Math.max(2_000, BlockTime[existing.blockchain])
          await this.mq.send(
            DepositConfirmQueue.name,
            { depositId: existing.id, blockchain: existing.blockchain, checkAttempt: checkAttempt + 1 },
            {
              db: fromDrizzle(tx, sql),
              startAfter: new Date(Date.now() + delayMs),
              singletonKey: `deposit:confirm:${existing.id}:${checkAttempt + 1}`,
            },
          )
        })
        return DepositStatus.Pending
      }

      default:
        throw new NeverError(status)
    }
  }

  /** Transitions a deposit to `confirmed`, credits Ledger, settles Invoice, and emits confirmed webhook. */
  async confirmDeposit(depositId: string, blockNumber: number): Promise<DepositStatus> {
    return this.database.db.transaction(async (tx) => {
      const [dep] = await tx.select().from(deposits).where(eq(deposits.id, depositId)).for("update").limit(1)
      if (!dep) {
        return DepositStatus.Orphaned
      }
      if (dep.status !== DepositStatus.Pending) {
        return dep.status
      }

      const [updated] = await tx
        .update(deposits)
        .set({
          status: DepositStatus.Confirmed,
          blockNumber,
          confirmedAt: new Date(),
          missingChecks: 0,
          updatedAt: new Date(),
        })
        .where(eq(deposits.id, dep.id))
        .returning()

      await this.ledgerService.recordDepositConfirmation(tx, {
        depositId: updated.id,
        walletId: updated.walletId,
        userId: updated.userId,
        blockchain: updated.blockchain,
        token: updated.token,
        amountMinor: BigInt(updated.amountMinor),
        txid: updated.txid,
      })

      const [wallet] = await tx
        .select({ chargeId: chargeWallets.chargeId })
        .from(chargeWallets)
        .where(eq(chargeWallets.id, updated.walletId))
        .limit(1)

      if (wallet) {
        const [charge] = await tx.select().from(charges).where(eq(charges.id, wallet.chargeId)).limit(1)
        if (charge) {
          if (charge.projectId) {
            const isInvoice = charge.type === ChargeType.Invoice
            await this.webhooksService.enqueueInTx(tx, {
              projectId: charge.projectId,
              type: isInvoice ? WebhookType.Invoice : WebhookType.Charge,
              event: isInvoice ? InvoiceEvent.ConfirmedPayment : ChargeEvent.ConfirmedPayment,
              data: this.buildPaymentWebhookData(charge, updated),
            })
          }
          if (charge.type === ChargeType.Invoice) {
            await this.invoicesService.processDepositSettlementInTx(tx, {
              chargeId: charge.id,
              deposit: updated,
              isReorg: false,
            })
          }
        }
      }

      return DepositStatus.Confirmed
    })
  }

  /**
   * Marks a deposit as `orphaned` (reorg/failed). If it was previously `confirmed`,
   * reverses its Ledger credit exactly once and re-evaluates invoice settlement state.
   */
  async orphanDeposit(depositId: string, emitWebhook = true): Promise<DepositStatus> {
    return this.database.db.transaction(async (tx) => {
      const [dep] = await tx.select().from(deposits).where(eq(deposits.id, depositId)).for("update").limit(1)
      if (!dep || dep.status === DepositStatus.Orphaned) {
        return DepositStatus.Orphaned
      }

      const wasConfirmed = dep.status === DepositStatus.Confirmed

      const [updated] = await tx
        .update(deposits)
        .set({
          status: DepositStatus.Orphaned,
          updatedAt: new Date(),
        })
        .where(eq(deposits.id, dep.id))
        .returning()

      if (wasConfirmed) {
        const [originalLedgerTx] = await tx
          .select({ id: ledgerTransactions.id })
          .from(ledgerTransactions)
          .where(eq(ledgerTransactions.idempotencyKey, `deposit:confirm:${dep.id}`))
          .limit(1)

        if (originalLedgerTx) {
          await this.ledgerService.recordDepositReorg(tx, {
            depositId: dep.id,
            originalTxId: originalLedgerTx.id,
          })
        }
      }

      const [wallet] = await tx
        .select({ chargeId: chargeWallets.chargeId })
        .from(chargeWallets)
        .where(eq(chargeWallets.id, updated.walletId))
        .limit(1)

      if (wallet) {
        const [charge] = await tx.select().from(charges).where(eq(charges.id, wallet.chargeId)).limit(1)
        if (charge) {
          if (emitWebhook && charge.projectId) {
            const isInvoice = charge.type === ChargeType.Invoice
            await this.webhooksService.enqueueInTx(tx, {
              projectId: charge.projectId,
              type: isInvoice ? WebhookType.Invoice : WebhookType.Charge,
              event: isInvoice ? InvoiceEvent.FailedPayment : ChargeEvent.FailedPayment,
              data: this.buildPaymentWebhookData(charge, updated),
            })
          }
          if (wasConfirmed && charge.type === ChargeType.Invoice) {
            await this.invoicesService.processDepositSettlementInTx(tx, {
              chargeId: charge.id,
              deposit: updated,
              isReorg: true,
            })
          }
        }
      }

      return DepositStatus.Orphaned
    })
  }

  @MQWork(DepositConfirmQueue, { batchSize: 10 })
  async handleConfirmJobs(jobs: Job<DepositConfirmJobPayload>[]): Promise<void> {
    for (const job of jobs) {
      try {
        await this.checkAndAdvanceDeposit(job.data.depositId, job.data.checkAttempt ?? 0)
      } catch (error) {
        this.logger.error({
          message: "Failed to check deposit confirmation",
          depositId: job.data.depositId,
          blockchain: job.data.blockchain,
          error: ErrorService.serialize(error),
        })
        throw error
      }
    }
  }

  private buildPaymentWebhookData(charge: typeof charges.$inferSelect, dep: DepositRecord): Record<string, unknown> {
    const decimals = TokenService.getDecimals(dep.token, dep.blockchain)
    return {
      id: charge.id,
      tx: {
        id: dep.id,
        txid: dep.txid,
        amount: TokenService.fromMinorUnits(dep.amountMinor, {
          token: dep.token,
          blockchain: dep.blockchain,
        }).toFixed(decimals),
        token: dep.token,
        blockchain: dep.blockchain,
        detectedAt: dep.createdAt.toISOString(),
      },
      meta: {
        reference: charge.reference,
      },
    }
  }
}
