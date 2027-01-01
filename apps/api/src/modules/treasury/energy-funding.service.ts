import { BroadcastRejectedError, ChainAdapterRegistry } from "@chains"
import { MQ, MQWork } from "@mq"
import { Injectable, Logger } from "@nestjs/common"
import { type Blockchain, BlockTime, type Token, TokenService } from "@share"
import { chargeWallets, energyFundings, energyFundingTransfers } from "@share/db/schema"
import { TransferExecutionStatus, TransferStage } from "@share/entities"
import { ErrorService, NeverError } from "@share/errors"
import { and, eq, inArray, sql } from "drizzle-orm"
import { fromDrizzle, type Job } from "pg-boss"
import { DatabaseService } from "../../db/database.service"
import { AddressAllocatorService } from "../chains/chains.module"
import { LedgerService } from "../ledger"
import { type EnergyFundExecuteJobPayload, EnergyFundExecuteQueue } from "./treasury.queues"
import { WithdrawalsService } from "./withdrawals.service"

const MAX_ENERGY_BROADCAST_RETRIES = 10

/**
 * Computes exact per-wallet native gas shortfall (`target - current`, clamped at 0n).
 * Preserves leftover native dust so already-funded wallets are skipped without over-funding.
 */
export function calculateWalletTopUpAmount(params: {
  targetNativeGasMinor: bigint
  currentNativeBalanceMinor: bigint
}): bigint {
  if (params.currentNativeBalanceMinor >= params.targetNativeGasMinor) {
    return 0n
  }
  return params.targetNativeGasMinor - params.currentNativeBalanceMinor
}

export interface PlannedTopUp {
  readonly walletId: bigint
  readonly topUpMinor: bigint
}

export interface EnergyFundingStepResult {
  readonly status: TransferExecutionStatus
  readonly withdrawalId?: bigint
  readonly sweepTransferIds?: string[]
}

@Injectable()
export class EnergyFundingService {
  protected readonly logger = new Logger(EnergyFundingService.name)

  constructor(
    protected readonly database: DatabaseService,
    protected readonly mq: MQ,
    protected readonly chainRegistry: ChainAdapterRegistry,
    protected readonly addressAllocator: AddressAllocatorService,
    protected readonly ledgerService: LedgerService,
    protected readonly withdrawalsService: WithdrawalsService,
  ) {}

  async planDeltaTopUp(params: {
    userId: bigint
    mainWalletId: bigint
    blockchain: Blockchain
    token: Token
    targetWalletIds: readonly bigint[]
    requiredNativeGasMinor: bigint
    recipient: string
    minWalletBalanceInUsd: string
    maxFeePercent?: number
    startWithdrawalProcess: boolean
  }): Promise<{
    fundingId: bigint | null
    transferIds: string[]
    planned: PlannedTopUp[]
    skippedWalletIds: bigint[]
  }> {
    const adapter = this.chainRegistry.getOrThrow(params.blockchain)
    const nativeToken = TokenService.getNativeToken(params.blockchain)
    const activeStatuses = [
      TransferExecutionStatus.Planned,
      TransferExecutionStatus.TransactionCreated,
      TransferExecutionStatus.Broadcasted,
    ]

    // Exclude target wallets that already have an in-flight energy top-up on this blockchain
    const activeTargetRows =
      params.targetWalletIds.length > 0
        ? await this.database.db
            .select({ targetWalletId: energyFundingTransfers.targetWalletId })
            .from(energyFundingTransfers)
            .innerJoin(energyFundings, eq(energyFundings.id, energyFundingTransfers.fundingId))
            .where(
              and(
                eq(energyFundings.blockchain, params.blockchain),
                inArray(energyFundingTransfers.targetWalletId, [...params.targetWalletIds]),
                inArray(energyFundingTransfers.status, activeStatuses),
              ),
            )
        : []
    const busyTargetIds = new Set(activeTargetRows.map((r) => r.targetWalletId))

    // Ledger balance on mainWallet already excludes active `clearing:energy` reservations.
    const [mainBalanceMinor, [mainWallet]] = await Promise.all([
      this.ledgerService.getWalletBalanceMinor(this.database.db, {
        walletId: params.mainWalletId,
        blockchain: params.blockchain,
        token: nativeToken,
      }),
      this.database.db.select().from(chargeWallets).where(eq(chargeWallets.id, params.mainWalletId)).limit(1),
    ])

    let perTransferGasFeeMinor = 0n
    if (mainWallet?.address) {
      try {
        const feeEst = await adapter.estimateFee({
          from: mainWallet.address,
          to: params.recipient,
          token: nativeToken,
          amountMinor: params.requiredNativeGasMinor,
        })
        perTransferGasFeeMinor = feeEst.feeMinor
      } catch {
        perTransferGasFeeMinor = 0n
      }
    }

    let remainingMainMinor = mainBalanceMinor

    const planned: PlannedTopUp[] = []
    const skippedWalletIds: bigint[] = []

    for (const walletId of params.targetWalletIds) {
      if (walletId === params.mainWalletId || busyTargetIds.has(walletId)) {
        skippedWalletIds.push(walletId)
        continue
      }

      const currentNative = await this.ledgerService.getWalletBalanceMinor(this.database.db, {
        walletId,
        blockchain: params.blockchain,
        token: nativeToken,
      })
      const delta = calculateWalletTopUpAmount({
        targetNativeGasMinor: params.requiredNativeGasMinor,
        currentNativeBalanceMinor: currentNative,
      })
      if (delta <= 0n) {
        skippedWalletIds.push(walletId)
        continue
      }

      const totalCost = delta + perTransferGasFeeMinor
      if (remainingMainMinor < totalCost) {
        this.logger.warn({
          message: "Skipping energy funding transfer: insufficient remaining mainWallet gas balance",
          mainWalletId: params.mainWalletId.toString(),
          targetWalletId: walletId.toString(),
          requiredMinor: totalCost.toString(),
          remainingMinor: remainingMainMinor.toString(),
        })
        skippedWalletIds.push(walletId)
        continue
      }

      remainingMainMinor -= totalCost
      planned.push({ walletId, topUpMinor: delta })
    }

    if (planned.length === 0) {
      return { fundingId: null, transferIds: [], planned, skippedWalletIds }
    }

    const result = await this.database.db.transaction(async (tx) => {
      const [funding] = await tx
        .insert(energyFundings)
        .values({
          userId: params.userId,
          mainWalletId: params.mainWalletId,
          blockchain: params.blockchain,
          token: params.token,
          stage: TransferStage.InProcess,
          targetAmountMinor: params.requiredNativeGasMinor.toString(),
          recipient: params.recipient,
          startWithdrawalProcess: params.startWithdrawalProcess,
          meta: {
            minWalletBalanceInUsd: params.minWalletBalanceInUsd,
            ...(params.maxFeePercent !== undefined ? { maxFeePercent: params.maxFeePercent } : {}),
          },
        })
        .returning()

      const transferIds: string[] = []

      for (const item of planned) {
        const [transfer] = await tx
          .insert(energyFundingTransfers)
          .values({
            fundingId: funding.id,
            targetWalletId: item.walletId,
            amountMinor: item.topUpMinor.toString(),
            estimatedFeeMinor: perTransferGasFeeMinor.toString(),
            status: TransferExecutionStatus.Planned,
          })
          .returning()

        // Reserve native gas from mainWallet -> clearing:energy atomically on planning
        await this.ledgerService.reserveEnergyFunding(tx, {
          transferId: transfer.id,
          mainWalletId: params.mainWalletId,
          userId: params.userId,
          blockchain: params.blockchain,
          amountMinor: item.topUpMinor,
          estimatedFeeMinor: perTransferGasFeeMinor,
        })

        await this.mq.send(
          EnergyFundExecuteQueue.name,
          { transferId: transfer.id, blockchain: params.blockchain, checkAttempt: 0 },
          {
            db: fromDrizzle(tx, sql),
            singletonKey: `energy:exec:${transfer.id}:0`,
          },
        )

        transferIds.push(transfer.id)
      }

      return { fundingId: funding.id, transferIds }
    })

    return { ...result, planned, skippedWalletIds }
  }

  /**
   * Executes one state-machine step for an energy funding transfer:
   * - `Planned`: atomically claims, builds/signs native gas top-up from `mainWallet` -> `targetWallet`, broadcasts.
   * - `Broadcasted`: checks confirmation status; on finality records double-entry `energy_fund` and
   *   automatically starts `WithdrawalsService.createSweep` if all transfers finished and `startWithdrawalProcess` is true.
   */
  async executeFundingStep(transferId: string, checkAttempt = 0): Promise<EnergyFundingStepResult> {
    const [row] = await this.database.db
      .select({
        transfer: energyFundingTransfers,
        funding: energyFundings,
      })
      .from(energyFundingTransfers)
      .innerJoin(energyFundings, eq(energyFundings.id, energyFundingTransfers.fundingId))
      .where(eq(energyFundingTransfers.id, transferId))
      .limit(1)

    if (!row) {
      return { status: TransferExecutionStatus.Failed }
    }

    const { transfer, funding } = row
    if (transfer.status === TransferExecutionStatus.Completed || transfer.status === TransferExecutionStatus.Failed) {
      return { status: transfer.status }
    }

    const adapter = this.chainRegistry.getOrThrow(funding.blockchain)
    const nativeToken = TokenService.getNativeToken(funding.blockchain)

    if (transfer.status === TransferExecutionStatus.Planned) {
      // Short DB transaction: serialize per mainWalletId via advisory lock + in-flight check
      // so we never hold a PostgreSQL connection open across external RPC calls and never collide on EVM nonces.
      const claimResult = await this.database.db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(${funding.mainWalletId})`)

        const [inFlight] = await tx
          .select({ id: energyFundingTransfers.id })
          .from(energyFundingTransfers)
          .innerJoin(energyFundings, eq(energyFundings.id, energyFundingTransfers.fundingId))
          .where(
            and(
              eq(energyFundings.mainWalletId, funding.mainWalletId),
              eq(energyFundingTransfers.status, TransferExecutionStatus.TransactionCreated),
            ),
          )
          .limit(1)

        if (inFlight) {
          await this.mq.send(
            EnergyFundExecuteQueue.name,
            { transferId: transfer.id, blockchain: funding.blockchain, checkAttempt: checkAttempt + 1 },
            {
              db: fromDrizzle(tx, sql),
              startAfter: new Date(Date.now() + 1_500),
              singletonKey: `energy:wait:${transfer.id}:${checkAttempt + 1}`,
            },
          )
          return { kind: "deferred" as const }
        }

        const [claimed] = await tx
          .update(energyFundingTransfers)
          .set({ status: TransferExecutionStatus.TransactionCreated })
          .where(
            and(
              eq(energyFundingTransfers.id, transfer.id),
              eq(energyFundingTransfers.status, TransferExecutionStatus.Planned),
            ),
          )
          .returning()

        return claimed ? { kind: "claimed" as const, claimed } : { kind: "already_claimed" as const }
      })

      if (claimResult.kind !== "claimed") {
        return { status: transfer.status }
      }

      const { claimed } = claimResult

      const [[mainWallet], [targetWallet]] = await Promise.all([
        this.database.db.select().from(chargeWallets).where(eq(chargeWallets.id, funding.mainWalletId)).limit(1),
        this.database.db.select().from(chargeWallets).where(eq(chargeWallets.id, claimed.targetWalletId)).limit(1),
      ])

      if (!mainWallet?.address || !targetWallet?.address) {
        await this.markFundingTransferFailed(claimed.id, "Main or target wallet address missing")
        return { status: TransferExecutionStatus.Failed }
      }

      const seedHex = this.addressAllocator.deriveChargeSeedHex(mainWallet.chargeId)
      let built: Awaited<ReturnType<typeof adapter.buildAndSignTransfer>>
      try {
        built = await adapter.buildAndSignTransfer({
          from: mainWallet.address,
          to: targetWallet.address,
          token: nativeToken,
          amountMinor: BigInt(claimed.amountMinor),
          seedHex,
          derivationIndex: mainWallet.derivationIndex,
        })
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        await this.markFundingTransferFailed(claimed.id, reason)
        return { status: TransferExecutionStatus.Failed }
      }

      const txMeta: Record<string, unknown> = {
        address: mainWallet.address,
        ...built.meta,
      }

      // Two-phase persistence: store signed tx before calling broadcast.
      await this.database.db
        .update(energyFundingTransfers)
        .set({
          feeCostMinor: built.feeMinor.toString(),
          tx: { txid: built.txid, raw: built.rawTx, meta: txMeta },
        })
        .where(eq(energyFundingTransfers.id, claimed.id))

      let broadcasted: Awaited<ReturnType<typeof adapter.broadcast>>
      try {
        broadcasted = await adapter.broadcast(built.rawTx)
      } catch (error) {
        if (error instanceof BroadcastRejectedError) {
          await this.markFundingTransferFailed(claimed.id, error.message)
          return { status: TransferExecutionStatus.Failed }
        }
        const delayMs = Math.max(3_000, BlockTime[funding.blockchain])
        await this.mq.send(
          EnergyFundExecuteQueue.name,
          { transferId: claimed.id, blockchain: funding.blockchain, checkAttempt: checkAttempt + 1 },
          {
            startAfter: new Date(Date.now() + delayMs),
            singletonKey: `energy:recover:${claimed.id}:${checkAttempt + 1}`,
          },
        )
        return { status: TransferExecutionStatus.TransactionCreated }
      }

      await this.promoteFundingToBroadcasted(
        claimed.id,
        funding.blockchain,
        built.feeMinor.toString(),
        { txid: broadcasted.txid, raw: built.rawTx, meta: txMeta },
        checkAttempt,
      )

      return { status: TransferExecutionStatus.Broadcasted }
    }

    if (transfer.status === TransferExecutionStatus.TransactionCreated) {
      if (!transfer.tx?.raw || !transfer.tx?.txid) {
        const isStale = checkAttempt > 0 || Date.now() - transfer.createdAt.getTime() > 60_000
        if (!isStale) {
          return { status: TransferExecutionStatus.TransactionCreated }
        }
        await this.markFundingTransferFailed(transfer.id, "Transaction data missing after creation")
        return { status: TransferExecutionStatus.Failed }
      }

      const [mainWallet] = await this.database.db
        .select({ address: chargeWallets.address })
        .from(chargeWallets)
        .where(eq(chargeWallets.id, funding.mainWalletId))
        .limit(1)
      const checkMeta: Record<string, unknown> = {
        ...(mainWallet?.address ? { address: mainWallet.address } : {}),
        ...transfer.tx.meta,
      }

      const existingStatus = await adapter.checkTransaction(transfer.tx.txid, checkMeta)
      if (existingStatus.state === "confirmed" || existingStatus.state === "pending") {
        await this.promoteFundingToBroadcasted(
          transfer.id,
          funding.blockchain,
          transfer.feeCostMinor,
          transfer.tx,
          checkAttempt,
        )
        return { status: TransferExecutionStatus.Broadcasted }
      }
      if (existingStatus.state === "failed") {
        await this.markFundingTransferFailed(transfer.id, existingStatus.reason)
        return { status: TransferExecutionStatus.Failed }
      }

      try {
        const broadcasted = await adapter.broadcast(transfer.tx.raw)
        await this.promoteFundingToBroadcasted(
          transfer.id,
          funding.blockchain,
          transfer.feeCostMinor,
          { txid: broadcasted.txid, raw: transfer.tx.raw, meta: checkMeta },
          checkAttempt,
        )
        return { status: TransferExecutionStatus.Broadcasted }
      } catch (error) {
        if (error instanceof BroadcastRejectedError) {
          await this.markFundingTransferFailed(transfer.id, error.message)
          return { status: TransferExecutionStatus.Failed }
        }
        if (checkAttempt < MAX_ENERGY_BROADCAST_RETRIES) {
          const delayMs = Math.max(3_000, BlockTime[funding.blockchain])
          await this.mq.send(
            EnergyFundExecuteQueue.name,
            { transferId: transfer.id, blockchain: funding.blockchain, checkAttempt: checkAttempt + 1 },
            {
              startAfter: new Date(Date.now() + delayMs),
              singletonKey: `energy:recover:${transfer.id}:${checkAttempt + 1}`,
            },
          )
          return { status: TransferExecutionStatus.TransactionCreated }
        }
        const reason = error instanceof Error ? error.message : String(error)
        await this.markFundingTransferFailed(transfer.id, `Broadcast recovery exhausted: ${reason}`)
        return { status: TransferExecutionStatus.Failed }
      }
    }

    if (transfer.status === TransferExecutionStatus.Broadcasted && transfer.tx?.txid) {
      const [mainWallet] = await this.database.db
        .select({ address: chargeWallets.address })
        .from(chargeWallets)
        .where(eq(chargeWallets.id, funding.mainWalletId))
        .limit(1)
      const checkMeta: Record<string, unknown> = {
        ...(mainWallet?.address ? { address: mainWallet.address } : {}),
        ...transfer.tx.meta,
      }
      const txStatus = await adapter.checkTransaction(transfer.tx.txid, checkMeta)
      switch (txStatus.state) {
        case "confirmed": {
          const actualFeeMinor = txStatus.actualFeeMinor ?? BigInt(transfer.feeCostMinor)
          const estimatedFeeMinor = BigInt(transfer.estimatedFeeMinor)

          const shouldStartWalletSweep = await this.database.db.transaction(async (tx) => {
            const [lockedTransfer] = await tx
              .select()
              .from(energyFundingTransfers)
              .where(eq(energyFundingTransfers.id, transfer.id))
              .for("update")
              .limit(1)
            if (!lockedTransfer || lockedTransfer.status !== TransferExecutionStatus.Broadcasted) {
              return false
            }

            await tx
              .update(energyFundingTransfers)
              .set({
                status: TransferExecutionStatus.Completed,
                feeCostMinor: actualFeeMinor.toString(),
                finishedAt: new Date(),
              })
              .where(eq(energyFundingTransfers.id, transfer.id))

            await this.ledgerService.settleEnergyFunding(tx, {
              transferId: transfer.id,
              mainWalletId: funding.mainWalletId,
              targetWalletId: transfer.targetWalletId,
              userId: funding.userId,
              blockchain: funding.blockchain,
              amountMinor: BigInt(transfer.amountMinor),
              estimatedFeeMinor,
              actualFeeMinor,
              txid: transfer.tx!.txid,
            })

            // Close parent funding stage once all sibling transfers reach a terminal state.
            const [lockedFunding] = await tx
              .select({ stage: energyFundings.stage })
              .from(energyFundings)
              .where(eq(energyFundings.id, funding.id))
              .for("update")
              .limit(1)

            if (lockedFunding && lockedFunding.stage !== TransferStage.Finished) {
              const siblingTransfers = await tx
                .select({ status: energyFundingTransfers.status })
                .from(energyFundingTransfers)
                .where(eq(energyFundingTransfers.fundingId, funding.id))

              const allTerminal = siblingTransfers.every(
                (item) =>
                  item.status === TransferExecutionStatus.Completed || item.status === TransferExecutionStatus.Failed,
              )
              if (allTerminal) {
                await tx
                  .update(energyFundings)
                  .set({ stage: TransferStage.Finished, finishedAt: new Date() })
                  .where(eq(energyFundings.id, funding.id))
              }
            }

            return funding.startWithdrawalProcess
          })

          // Per-wallet pipeline (no batch barrier): immediately start THIS wallet's sweep upon gas finality
          // so other already-funded wallets never wait on a slow or failed sibling transfer.
          if (shouldStartWalletSweep) {
            const sweep = await this.withdrawalsService.createSweep({
              userId: funding.userId,
              blockchain: funding.blockchain,
              token: funding.token,
              recipient: funding.recipient,
              walletIds: [transfer.targetWalletId],
              fundingId: funding.id,
              maxFeePercent: funding.meta?.maxFeePercent,
            })
            return {
              status: TransferExecutionStatus.Completed,
              withdrawalId: sweep.withdrawalId,
              sweepTransferIds: sweep.transferIds,
            }
          }

          return { status: TransferExecutionStatus.Completed }
        }
        case "failed": {
          await this.markFundingTransferFailed(transfer.id, txStatus.reason)
          return { status: TransferExecutionStatus.Failed }
        }
        case "pending":
        case "not_found": {
          if (checkAttempt < 120) {
            const delayMs = Math.max(3_000, BlockTime[funding.blockchain])
            await this.mq.send(
              EnergyFundExecuteQueue.name,
              { transferId: transfer.id, blockchain: funding.blockchain, checkAttempt: checkAttempt + 1 },
              {
                startAfter: new Date(Date.now() + delayMs),
                singletonKey: `energy:exec:${transfer.id}:${checkAttempt + 1}`,
              },
            )
          }
          return { status: TransferExecutionStatus.Broadcasted }
        }
        default:
          throw new NeverError(txStatus)
      }
    }

    return { status: transfer.status }
  }

  private async promoteFundingToBroadcasted(
    transferId: string,
    blockchain: Blockchain,
    feeCostMinor: string,
    txPayload: { txid: string; raw: string; meta?: Record<string, unknown> },
    checkAttempt: number,
  ): Promise<void> {
    await this.database.db.transaction(async (tx) => {
      await tx
        .update(energyFundingTransfers)
        .set({
          status: TransferExecutionStatus.Broadcasted,
          feeCostMinor,
          tx: txPayload,
        })
        .where(eq(energyFundingTransfers.id, transferId))

      const delayMs = Math.max(2_000, BlockTime[blockchain])
      await this.mq.send(
        EnergyFundExecuteQueue.name,
        { transferId, blockchain, checkAttempt: checkAttempt + 1 },
        {
          db: fromDrizzle(tx, sql),
          startAfter: new Date(Date.now() + delayMs),
          singletonKey: `energy:exec:${transferId}:${checkAttempt + 1}`,
        },
      )
    })
  }

  private async markFundingTransferFailed(transferId: string, reason: string): Promise<void> {
    await this.database.db.transaction(async (tx) => {
      const [locked] = await tx
        .select()
        .from(energyFundingTransfers)
        .where(eq(energyFundingTransfers.id, transferId))
        .for("update")
        .limit(1)
      if (
        !locked ||
        locked.status === TransferExecutionStatus.Completed ||
        locked.status === TransferExecutionStatus.Failed
      ) {
        return
      }

      await tx
        .update(energyFundingTransfers)
        .set({
          status: TransferExecutionStatus.Failed,
          errorMessage: reason,
          finishedAt: new Date(),
        })
        .where(eq(energyFundingTransfers.id, transferId))

      // Release reserved gas from clearing:energy back to mainWallet
      await this.ledgerService.releaseEnergyFunding(tx, { transferId })

      const [lockedFunding] = await tx
        .select()
        .from(energyFundings)
        .where(eq(energyFundings.id, locked.fundingId))
        .for("update")
        .limit(1)
      if (!lockedFunding || lockedFunding.stage === TransferStage.Finished) {
        return
      }

      const siblings = await tx
        .select({ status: energyFundingTransfers.status })
        .from(energyFundingTransfers)
        .where(eq(energyFundingTransfers.fundingId, lockedFunding.id))

      const allTerminal = siblings.every(
        (item) => item.status === TransferExecutionStatus.Completed || item.status === TransferExecutionStatus.Failed,
      )
      if (allTerminal) {
        await tx
          .update(energyFundings)
          .set({ stage: TransferStage.Finished, finishedAt: new Date() })
          .where(eq(energyFundings.id, lockedFunding.id))
      }
    })
  }

  @MQWork(EnergyFundExecuteQueue, { batchSize: 1 })
  async handleEnergyFundingJobs(jobs: Job<EnergyFundExecuteJobPayload>[]): Promise<void> {
    for (const job of jobs) {
      try {
        await this.executeFundingStep(job.data.transferId, job.data.checkAttempt ?? 0)
      } catch (error) {
        this.logger.error({
          message: "Failed to execute energy funding transfer",
          transferId: job.data.transferId,
          error: ErrorService.serialize(error),
        })
        throw error
      }
    }
  }
}
