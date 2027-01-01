import { BroadcastRejectedError, ChainAdapterRegistry } from "@chains"
import { MQ, MQWork } from "@mq"
import { Injectable, Logger } from "@nestjs/common"
import { type Blockchain, BlockTime, FiatCurrency, type Token, TokenService } from "@share"
import {
  chargeWallets,
  type ConsolidatedWalletAllocation,
  deposits,
  withdrawals,
  withdrawalTransfers,
} from "@share/db/schema"
import { DepositStatus, TransferExecutionStatus, TransferStage } from "@share/entities"
import { ErrorService, NeverError } from "@share/errors"
import { Numeric } from "@share/numeric"
import { and, eq, inArray, ne, sql } from "drizzle-orm"
import { fromDrizzle, type Job } from "pg-boss"
import { DatabaseService } from "../../db/database.service"
import { AddressAllocatorService } from "../chains/chains.module"
import { CurrencyConverterService } from "../currency-converter/currency-converter.module"
import { LedgerService } from "../ledger"
import { type SweepExecuteJobPayload, SweepExecuteQueue } from "./treasury.queues"

const MAX_SWEEP_CONFIRM_CHECKS = 120
const MAX_SWEEP_BROADCAST_RETRIES = 10

@Injectable()
export class WithdrawalsService {
  protected readonly logger = new Logger(WithdrawalsService.name)

  constructor(
    protected readonly database: DatabaseService,
    protected readonly mq: MQ,
    protected readonly chainRegistry: ChainAdapterRegistry,
    protected readonly addressAllocator: AddressAllocatorService,
    protected readonly ledgerService: LedgerService,
    protected readonly currencyConverter: CurrencyConverterService,
  ) {}

  async createSweep(params: {
    userId: bigint
    blockchain: Blockchain
    token: Token
    recipient: string
    walletIds: readonly bigint[]
    fundingId?: bigint | null
    maxFeePercent?: number
  }): Promise<{ withdrawalId: bigint; transferIds: string[] }> {
    const adapter = this.chainRegistry.getOrThrow(params.blockchain)
    if (!adapter.validateAddress(params.recipient)) {
      throw new Error(`Invalid sweep recipient address for ${params.blockchain}: ${params.recipient}`)
    }

    const nativeToken = TokenService.getNativeToken(params.blockchain)
    const isNative = nativeToken === params.token
    const minAccountReserve = isNative ? (adapter.capabilities.minAccountReserveMinor ?? 0n) : 0n

    const transferPlans: Array<{
      walletId: bigint
      amountMinor: bigint
      estimatedFeeMinor: bigint
      consolidationWallets?: ConsolidatedWalletAllocation[]
    }> = []

    if (adapter.family === "utxo" && params.walletIds.length > 1) {
      // Multi-wallet UTXO consolidation: merge unspent UTXOs from all eligible wallets
      // into ONE single PSBT transaction paying the cold vault (saves ~60-70% in fees).
      const eligibleUtxoWallets: Array<{
        walletId: bigint
        address: string
        balanceMinor: bigint
        utxos: Array<Record<string, unknown>>
      }> = []

      for (const walletId of params.walletIds) {
        const [wallet] = await this.database.db
          .select()
          .from(chargeWallets)
          .where(eq(chargeWallets.id, walletId))
          .limit(1)
        if (!wallet?.address) continue

        const balanceMinor = await this.ledgerService.getWalletBalanceMinor(this.database.db, {
          walletId,
          blockchain: params.blockchain,
          token: params.token,
        })
        if (balanceMinor <= minAccountReserve) continue

        const utxos = await this.loadUnspentUtxos(walletId, params.blockchain)
        if (utxos.length === 0) continue

        eligibleUtxoWallets.push({ walletId, address: wallet.address, balanceMinor, utxos })
      }

      if (eligibleUtxoWallets.length > 0) {
        const allUtxos = eligibleUtxoWallets.flatMap((w) => w.utxos)
        const totalBalanceMinor = eligibleUtxoWallets.reduce((sum, w) => sum + w.balanceMinor, 0n)
        const feeEstimate = await adapter.estimateFee({
          from: eligibleUtxoWallets[0].address,
          to: params.recipient,
          token: params.token,
          amountMinor: totalBalanceMinor,
          utxos: allUtxos,
        })

        let feeGuardOk = true
        if (params.maxFeePercent !== undefined && params.maxFeePercent > 0) {
          const totalUsd = this.currencyConverter.convert(
            TokenService.fromMinorUnits(totalBalanceMinor, { token: params.token, blockchain: params.blockchain }),
            params.token,
            FiatCurrency.USD,
          )
          const feeUsd = this.currencyConverter.convert(
            TokenService.fromMinorUnits(feeEstimate.feeMinor, { token: nativeToken, blockchain: params.blockchain }),
            nativeToken,
            FiatCurrency.USD,
          )
          if (totalUsd.gt(0) && feeUsd.div(totalUsd).mul(100).gt(new Numeric(params.maxFeePercent))) {
            feeGuardOk = false
          }
        }

        const consolidatedAmount = totalBalanceMinor - feeEstimate.feeMinor
        if (feeGuardOk && consolidatedAmount > 0n) {
          // Allocate consolidated fee across participating wallets starting from largest balance down
          // so every wallet allocation satisfies `amountMinor + estimatedFeeMinor === wallet.balanceMinor`.
          const sortedDesc = [...eligibleUtxoWallets].sort((a, b) =>
            a.balanceMinor > b.balanceMinor ? -1 : a.balanceMinor < b.balanceMinor ? 1 : 0,
          )
          let remainingFee = feeEstimate.feeMinor
          const allocations: ConsolidatedWalletAllocation[] = sortedDesc.map((w) => {
            const feeShare = remainingFee > w.balanceMinor ? w.balanceMinor : remainingFee
            remainingFee -= feeShare
            return {
              walletId: w.walletId.toString(),
              amountMinor: (w.balanceMinor - feeShare).toString(),
              estimatedFeeMinor: feeShare.toString(),
            }
          })

          transferPlans.push({
            walletId: sortedDesc[0].walletId,
            amountMinor: consolidatedAmount,
            estimatedFeeMinor: feeEstimate.feeMinor,
            ...(allocations.length > 1 ? { consolidationWallets: allocations } : {}),
          })
        }
      }
    } else {
      for (const walletId of params.walletIds) {
        const [wallet] = await this.database.db
          .select()
          .from(chargeWallets)
          .where(eq(chargeWallets.id, walletId))
          .limit(1)
        if (!wallet?.address) continue

        const balanceMinor = await this.ledgerService.getWalletBalanceMinor(this.database.db, {
          walletId,
          blockchain: params.blockchain,
          token: params.token,
        })
        if (balanceMinor <= minAccountReserve) continue

        const utxos = adapter.family === "utxo" ? await this.loadUnspentUtxos(walletId, params.blockchain) : undefined
        if (adapter.family === "utxo" && (!utxos || utxos.length === 0)) continue

        const feeEstimate = await adapter.estimateFee({
          from: wallet.address,
          to: params.recipient,
          token: params.token,
          amountMinor: balanceMinor,
          utxos,
        })

        if (params.maxFeePercent !== undefined && params.maxFeePercent > 0) {
          const balanceUsd = this.currencyConverter.convert(
            TokenService.fromMinorUnits(balanceMinor, { token: params.token, blockchain: params.blockchain }),
            params.token,
            FiatCurrency.USD,
          )
          const feeUsd = this.currencyConverter.convert(
            TokenService.fromMinorUnits(feeEstimate.feeMinor, { token: nativeToken, blockchain: params.blockchain }),
            nativeToken,
            FiatCurrency.USD,
          )
          if (balanceUsd.gt(0) && feeUsd.div(balanceUsd).mul(100).gt(new Numeric(params.maxFeePercent))) {
            this.logger.warn({
              message: "Skipping wallet sweep due to maxFeePercent guard",
              walletId: walletId.toString(),
              blockchain: params.blockchain,
              token: params.token,
              feeUsd: feeUsd.toFixed(4),
              balanceUsd: balanceUsd.toFixed(4),
              maxFeePercent: params.maxFeePercent,
            })
            continue
          }
        }

        const sweepAmountMinor = isNative ? balanceMinor - feeEstimate.feeMinor - minAccountReserve : balanceMinor
        if (sweepAmountMinor <= 0n) continue

        transferPlans.push({
          walletId,
          amountMinor: sweepAmountMinor,
          estimatedFeeMinor: feeEstimate.feeMinor,
        })
      }
    }

    return this.database.db.transaction(async (tx) => {
      const [withdrawal] = await tx
        .insert(withdrawals)
        .values({
          userId: params.userId,
          fundingId: params.fundingId ?? null,
          blockchain: params.blockchain,
          token: params.token,
          stage: transferPlans.length > 0 ? TransferStage.InProcess : TransferStage.Finished,
          recipient: params.recipient,
          finishedAt: transferPlans.length > 0 ? null : new Date(),
        })
        .returning()

      const transferIds: string[] = []

      for (const plan of transferPlans) {
        const [transfer] = await tx
          .insert(withdrawalTransfers)
          .values({
            withdrawalId: withdrawal.id,
            walletId: plan.walletId,
            amountMinor: plan.amountMinor.toString(),
            estimatedFeeMinor: plan.estimatedFeeMinor.toString(),
            consolidationWallets: plan.consolidationWallets ?? null,
            status: TransferExecutionStatus.Planned,
          })
          .returning()

        if (plan.consolidationWallets && plan.consolidationWallets.length > 1) {
          await this.ledgerService.reserveConsolidatedSweep(tx, {
            transferId: transfer.id,
            userId: params.userId,
            blockchain: params.blockchain,
            token: params.token,
            allocations: plan.consolidationWallets.map((a) => ({
              walletId: BigInt(a.walletId),
              amountMinor: BigInt(a.amountMinor),
              estimatedFeeMinor: BigInt(a.estimatedFeeMinor),
            })),
          })
        } else {
          await this.ledgerService.reserveSweep(tx, {
            transferId: transfer.id,
            walletId: plan.walletId,
            userId: params.userId,
            blockchain: params.blockchain,
            token: params.token,
            amountMinor: plan.amountMinor,
            estimatedFeeMinor: plan.estimatedFeeMinor,
          })
        }

        await this.mq.send(
          SweepExecuteQueue.name,
          { transferId: transfer.id, blockchain: params.blockchain, checkAttempt: 0 },
          {
            db: fromDrizzle(tx, sql),
            singletonKey: `sweep:exec:${transfer.id}:0`,
          },
        )

        transferIds.push(transfer.id)
      }

      return { withdrawalId: withdrawal.id, transferIds }
    })
  }

  async executeSweepStep(transferId: string, checkAttempt = 0): Promise<TransferExecutionStatus> {
    const [row] = await this.database.db
      .select({
        transfer: withdrawalTransfers,
        withdrawal: withdrawals,
      })
      .from(withdrawalTransfers)
      .innerJoin(withdrawals, eq(withdrawals.id, withdrawalTransfers.withdrawalId))
      .where(eq(withdrawalTransfers.id, transferId))
      .limit(1)

    if (!row) {
      return TransferExecutionStatus.Failed
    }

    const { transfer, withdrawal } = row
    if (transfer.status === TransferExecutionStatus.Completed || transfer.status === TransferExecutionStatus.Failed) {
      return transfer.status
    }

    const adapter = this.chainRegistry.getOrThrow(withdrawal.blockchain)

    if (transfer.status === TransferExecutionStatus.Planned) {
      const [claimed] = await this.database.db
        .update(withdrawalTransfers)
        .set({ status: TransferExecutionStatus.TransactionCreated })
        .where(
          and(eq(withdrawalTransfers.id, transfer.id), eq(withdrawalTransfers.status, TransferExecutionStatus.Planned)),
        )
        .returning()

      if (!claimed) {
        return transfer.status
      }

      const [wallet] = await this.database.db
        .select()
        .from(chargeWallets)
        .where(eq(chargeWallets.id, claimed.walletId))
        .limit(1)
      if (!wallet?.address) {
        return this.failAndReleaseSweep(claimed.id, withdrawal.id, "Wallet address missing")
      }

      const seedHex = this.addressAllocator.deriveChargeSeedHex(wallet.chargeId)
      let utxos: Array<Record<string, unknown>> | undefined
      if (adapter.family === "utxo") {
        if (claimed.consolidationWallets && claimed.consolidationWallets.length > 1) {
          const sourceIds = claimed.consolidationWallets.map((a) => BigInt(a.walletId))
          const sourceWallets = await this.database.db
            .select()
            .from(chargeWallets)
            .where(inArray(chargeWallets.id, sourceIds))

          const consolidatedUtxos: Array<Record<string, unknown>> = []
          for (const srcWallet of sourceWallets) {
            const walletUtxos = await this.loadUnspentUtxos(srcWallet.id, withdrawal.blockchain, claimed.id)
            const walletSeedHex = this.addressAllocator.deriveChargeSeedHex(srcWallet.chargeId)
            for (const u of walletUtxos) {
              consolidatedUtxos.push({
                ...u,
                seedHex: walletSeedHex,
                derivationIndex: srcWallet.derivationIndex,
              })
            }
          }
          utxos = consolidatedUtxos
        } else {
          utxos = await this.loadUnspentUtxos(wallet.id, withdrawal.blockchain, claimed.id)
        }
      }

      let built: Awaited<ReturnType<typeof adapter.buildAndSignTransfer>>
      try {
        built = await adapter.buildAndSignTransfer({
          from: wallet.address,
          to: withdrawal.recipient,
          token: withdrawal.token,
          amountMinor: BigInt(claimed.amountMinor),
          seedHex,
          derivationIndex: wallet.derivationIndex,
          maxFeeMinor: BigInt(claimed.estimatedFeeMinor),
          utxos,
        })
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        return this.failAndReleaseSweep(claimed.id, withdrawal.id, reason)
      }

      const txMeta: Record<string, unknown> = {
        address: wallet.address,
        ...built.meta,
      }

      // Two-phase persistence: save signed tx before broadcasting so crashes or RPC timeouts can recover safely.
      await this.database.db
        .update(withdrawalTransfers)
        .set({ tx: { txid: built.txid, raw: built.rawTx, meta: txMeta } })
        .where(eq(withdrawalTransfers.id, claimed.id))

      let broadcasted: Awaited<ReturnType<typeof adapter.broadcast>>
      try {
        broadcasted = await adapter.broadcast(built.rawTx)
      } catch (error) {
        if (error instanceof BroadcastRejectedError) {
          return this.failAndReleaseSweep(claimed.id, withdrawal.id, error.message)
        }
        // Ambiguous RPC/network error: keep TransactionCreated (do NOT release ledger reserve) and schedule recovery.
        const delayMs = Math.max(3_000, BlockTime[withdrawal.blockchain])
        await this.mq.send(
          SweepExecuteQueue.name,
          { transferId: claimed.id, blockchain: withdrawal.blockchain, checkAttempt: checkAttempt + 1 },
          {
            startAfter: new Date(Date.now() + delayMs),
            singletonKey: `sweep:recover:${claimed.id}:${checkAttempt + 1}`,
          },
        )
        return TransferExecutionStatus.TransactionCreated
      }

      await this.database.db.transaction(async (tx) => {
        await tx
          .update(withdrawalTransfers)
          .set({
            status: TransferExecutionStatus.Broadcasted,
            tx: { txid: broadcasted.txid, raw: built.rawTx, meta: txMeta },
          })
          .where(eq(withdrawalTransfers.id, claimed.id))

        const delayMs = Math.max(2_000, BlockTime[withdrawal.blockchain])
        await this.mq.send(
          SweepExecuteQueue.name,
          { transferId: claimed.id, blockchain: withdrawal.blockchain, checkAttempt: checkAttempt + 1 },
          {
            db: fromDrizzle(tx, sql),
            startAfter: new Date(Date.now() + delayMs),
            singletonKey: `sweep:exec:${claimed.id}:${checkAttempt + 1}`,
          },
        )
      })

      return TransferExecutionStatus.Broadcasted
    }

    if (transfer.status === TransferExecutionStatus.TransactionCreated) {
      if (!transfer.tx?.raw || !transfer.tx?.txid) {
        // Another worker may have just claimed Planned -> TransactionCreated and is actively signing.
        // Only treat missing tx payload as a crash on delayed recovery or after stale grace window.
        const isStale = checkAttempt > 0 || Date.now() - transfer.createdAt.getTime() > 60_000
        if (!isStale) {
          return TransferExecutionStatus.TransactionCreated
        }
        return this.failAndReleaseSweep(transfer.id, withdrawal.id, "Transaction data missing after creation")
      }

      const [wallet] = await this.database.db
        .select({ address: chargeWallets.address })
        .from(chargeWallets)
        .where(eq(chargeWallets.id, transfer.walletId))
        .limit(1)
      const checkMeta: Record<string, unknown> = {
        ...(wallet?.address ? { address: wallet.address } : {}),
        ...transfer.tx.meta,
      }

      const existingStatus = await adapter.checkTransaction(transfer.tx.txid, checkMeta)
      if (existingStatus.state === "confirmed" || existingStatus.state === "pending") {
        await this.promoteSweepToBroadcasted(transfer.id, withdrawal.blockchain, transfer.tx, checkAttempt)
        return TransferExecutionStatus.Broadcasted
      }
      if (existingStatus.state === "failed") {
        return this.failAndReleaseSweep(transfer.id, withdrawal.id, existingStatus.reason)
      }

      try {
        const broadcasted = await adapter.broadcast(transfer.tx.raw)
        await this.promoteSweepToBroadcasted(
          transfer.id,
          withdrawal.blockchain,
          { txid: broadcasted.txid, raw: transfer.tx.raw, meta: checkMeta },
          checkAttempt,
        )
        return TransferExecutionStatus.Broadcasted
      } catch (error) {
        if (error instanceof BroadcastRejectedError) {
          return this.failAndReleaseSweep(transfer.id, withdrawal.id, error.message)
        }
        if (checkAttempt < MAX_SWEEP_BROADCAST_RETRIES) {
          const delayMs = Math.max(3_000, BlockTime[withdrawal.blockchain])
          await this.mq.send(
            SweepExecuteQueue.name,
            { transferId: transfer.id, blockchain: withdrawal.blockchain, checkAttempt: checkAttempt + 1 },
            {
              startAfter: new Date(Date.now() + delayMs),
              singletonKey: `sweep:recover:${transfer.id}:${checkAttempt + 1}`,
            },
          )
        }
        return TransferExecutionStatus.TransactionCreated
      }
    }

    if (transfer.status === TransferExecutionStatus.Broadcasted && transfer.tx?.txid) {
      const [wallet] = await this.database.db
        .select({ address: chargeWallets.address })
        .from(chargeWallets)
        .where(eq(chargeWallets.id, transfer.walletId))
        .limit(1)
      const checkMeta: Record<string, unknown> = {
        ...(wallet?.address ? { address: wallet.address } : {}),
        ...transfer.tx.meta,
      }
      const status = await adapter.checkTransaction(transfer.tx.txid, checkMeta)
      switch (status.state) {
        case "confirmed": {
          const actualFeeMinor = status.actualFeeMinor ?? BigInt(transfer.estimatedFeeMinor)
          const cappedActualFee =
            actualFeeMinor > BigInt(transfer.estimatedFeeMinor) ? BigInt(transfer.estimatedFeeMinor) : actualFeeMinor

          await this.database.db.transaction(async (tx) => {
            const [locked] = await tx
              .select()
              .from(withdrawalTransfers)
              .where(eq(withdrawalTransfers.id, transfer.id))
              .for("update")
              .limit(1)
            if (!locked || locked.status !== TransferExecutionStatus.Broadcasted) {
              return
            }

            await tx
              .update(withdrawalTransfers)
              .set({
                status: TransferExecutionStatus.Completed,
                actualFeeMinor: cappedActualFee.toString(),
                finishedAt: new Date(),
              })
              .where(eq(withdrawalTransfers.id, transfer.id))

            await this.ledgerService.settleSweep(tx, {
              transferId: transfer.id,
              walletId: transfer.walletId,
              userId: withdrawal.userId,
              blockchain: withdrawal.blockchain,
              token: withdrawal.token,
              amountMinor: BigInt(transfer.amountMinor),
              estimatedFeeMinor: BigInt(transfer.estimatedFeeMinor),
              actualFeeMinor: cappedActualFee,
              txid: transfer.tx!.txid,
            })

            await this.maybeCloseWithdrawalInTx(tx, withdrawal.id)
          })
          return TransferExecutionStatus.Completed
        }
        case "failed":
          return this.failAndReleaseSweep(transfer.id, withdrawal.id, status.reason)
        case "pending":
        case "not_found": {
          if (checkAttempt < MAX_SWEEP_CONFIRM_CHECKS) {
            const delayMs = Math.max(3_000, BlockTime[withdrawal.blockchain])
            await this.mq.send(
              SweepExecuteQueue.name,
              { transferId: transfer.id, blockchain: withdrawal.blockchain, checkAttempt: checkAttempt + 1 },
              {
                startAfter: new Date(Date.now() + delayMs),
                singletonKey: `sweep:exec:${transfer.id}:${checkAttempt + 1}`,
              },
            )
          }
          return TransferExecutionStatus.Broadcasted
        }
        default:
          throw new NeverError(status)
      }
    }

    return transfer.status
  }

  @MQWork(SweepExecuteQueue, { batchSize: 1 })
  async handleSweepJobs(jobs: Job<SweepExecuteJobPayload>[]): Promise<void> {
    for (const job of jobs) {
      try {
        await this.executeSweepStep(job.data.transferId, job.data.checkAttempt ?? 0)
      } catch (error) {
        this.logger.error({
          message: "Failed to execute sweep transfer",
          transferId: job.data.transferId,
          error: ErrorService.serialize(error),
        })
        throw error
      }
    }
  }

  private async loadUnspentUtxos(
    walletId: bigint,
    blockchain: Blockchain,
    excludeTransferId?: string,
  ): Promise<Array<Record<string, unknown>>> {
    const priorConditions = [
      eq(withdrawals.blockchain, blockchain),
      ne(withdrawalTransfers.status, TransferExecutionStatus.Failed),
    ]
    if (excludeTransferId) {
      priorConditions.push(ne(withdrawalTransfers.id, excludeTransferId))
    }

    const [confirmedDeposits, priorTransfers] = await Promise.all([
      this.database.db
        .select({ utxoData: deposits.utxoData })
        .from(deposits)
        .where(and(eq(deposits.walletId, walletId), eq(deposits.status, DepositStatus.Confirmed))),
      this.database.db
        .select({ tx: withdrawalTransfers.tx })
        .from(withdrawalTransfers)
        .innerJoin(withdrawals, eq(withdrawals.id, withdrawalTransfers.withdrawalId))
        .where(and(...priorConditions)),
    ])

    const spentUtxos = new Set<string>()
    for (const prior of priorTransfers) {
      const spent = prior.tx?.meta?.spentUtxos
      if (Array.isArray(spent)) {
        for (const entry of spent) {
          if (typeof entry === "string") {
            spentUtxos.add(entry)
          }
        }
      }
    }

    return confirmedDeposits
      .flatMap((d) => d.utxoData ?? [])
      .filter((u) => !spentUtxos.has(`${String(u.txid)}:${String(u.vout)}`))
  }

  private async promoteSweepToBroadcasted(
    transferId: string,
    blockchain: Blockchain,
    txPayload: { txid: string; raw: string; meta?: Record<string, unknown> },
    checkAttempt: number,
  ): Promise<void> {
    await this.database.db.transaction(async (tx) => {
      await tx
        .update(withdrawalTransfers)
        .set({
          status: TransferExecutionStatus.Broadcasted,
          tx: txPayload,
        })
        .where(eq(withdrawalTransfers.id, transferId))

      const delayMs = Math.max(2_000, BlockTime[blockchain])
      await this.mq.send(
        SweepExecuteQueue.name,
        { transferId, blockchain, checkAttempt: checkAttempt + 1 },
        {
          db: fromDrizzle(tx, sql),
          startAfter: new Date(Date.now() + delayMs),
          singletonKey: `sweep:exec:${transferId}:${checkAttempt + 1}`,
        },
      )
    })
  }

  private async failAndReleaseSweep(
    transferId: string,
    withdrawalId: bigint,
    reason: string,
  ): Promise<TransferExecutionStatus> {
    return this.database.db.transaction(async (tx) => {
      const [locked] = await tx
        .select()
        .from(withdrawalTransfers)
        .where(eq(withdrawalTransfers.id, transferId))
        .for("update")
        .limit(1)
      if (
        !locked ||
        locked.status === TransferExecutionStatus.Completed ||
        locked.status === TransferExecutionStatus.Failed
      ) {
        return locked?.status ?? TransferExecutionStatus.Failed
      }

      await tx
        .update(withdrawalTransfers)
        .set({
          status: TransferExecutionStatus.Failed,
          errorMessage: reason,
          finishedAt: new Date(),
        })
        .where(eq(withdrawalTransfers.id, transferId))

      await this.ledgerService.releaseSweep(tx, { transferId })
      await this.maybeCloseWithdrawalInTx(tx, withdrawalId)
      return TransferExecutionStatus.Failed
    })
  }

  private async maybeCloseWithdrawalInTx(
    tx: Pick<DatabaseService["db"], "select" | "update">,
    withdrawalId: bigint,
  ): Promise<void> {
    const siblings = await tx
      .select({ status: withdrawalTransfers.status })
      .from(withdrawalTransfers)
      .where(eq(withdrawalTransfers.withdrawalId, withdrawalId))

    const allTerminal = siblings.every(
      (s) => s.status === TransferExecutionStatus.Completed || s.status === TransferExecutionStatus.Failed,
    )
    if (allTerminal) {
      await tx
        .update(withdrawals)
        .set({ stage: TransferStage.Finished, finishedAt: new Date() })
        .where(eq(withdrawals.id, withdrawalId))
    }
  }
}
