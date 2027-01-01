import { MQ, MQWork } from "@mq"
import { Injectable, Logger, OnApplicationBootstrap } from "@nestjs/common"
import {
  energyFundings,
  energyFundingTransfers,
  userSettings,
  withdrawals,
  withdrawalTransfers,
} from "@share/db/schema"
import { TransferExecutionStatus } from "@share/entities"
import { Env } from "@share/env"
import { ErrorService } from "@share/errors"
import { and, eq, inArray, lt } from "drizzle-orm"
import type { Job } from "pg-boss"
import { DatabaseService } from "../../db/database.service"
import { ForwardingService } from "./forwarding.service"
import {
  EnergyFundExecuteQueue,
  type ForwardingCycleJobPayload,
  ForwardingCycleQueue,
  SweepExecuteQueue,
  type TreasuryWatchdogJobPayload,
  TreasuryWatchdogQueue,
} from "./treasury.queues"

const ACTIVE_EXECUTION_STATUSES = [
  TransferExecutionStatus.Planned,
  TransferExecutionStatus.TransactionCreated,
  TransferExecutionStatus.Broadcasted,
]

export interface WatchdogSweepResult {
  readonly reEnqueuedSweeps: number
  readonly reEnqueuedEnergyFundings: number
}

export interface ForwardingBatchResult {
  readonly usersProcessed: number
  readonly actionsCount: number
  readonly errors: number
}

/**
 * Background treasury supervisor powered by PostgreSQL `pg-boss` schedules:
 * 1. Watchdog (`treasury.watchdog`, every 2m): rescues stale `Planned` / `TransactionCreated` / `Broadcasted`
 *    transfers after worker restarts or exhausted polling loops so funds are never stranded in clearing accounts.
 * 2. Forwarding cycle (`treasury.forwarding-cycle`, every 5m): automatically evaluates merchant forwarding rules.
 */
@Injectable()
export class TreasurySchedulerService implements OnApplicationBootstrap {
  protected readonly logger = new Logger(TreasurySchedulerService.name)

  constructor(
    protected readonly database: DatabaseService,
    protected readonly mq: MQ,
    protected readonly forwardingService: ForwardingService,
  ) {}

  async runWatchdog(staleThresholdMs = 5 * 60_000): Promise<WatchdogSweepResult> {
    const cutoff = new Date(Date.now() - staleThresholdMs)
    const bucket = Math.floor(Date.now() / 60_000)

    const [staleSweeps, staleEnergy] = await Promise.all([
      this.database.db
        .select({
          transferId: withdrawalTransfers.id,
          blockchain: withdrawals.blockchain,
        })
        .from(withdrawalTransfers)
        .innerJoin(withdrawals, eq(withdrawals.id, withdrawalTransfers.withdrawalId))
        .where(
          and(
            inArray(withdrawalTransfers.status, ACTIVE_EXECUTION_STATUSES),
            lt(withdrawalTransfers.createdAt, cutoff),
          ),
        )
        .limit(100),
      this.database.db
        .select({
          transferId: energyFundingTransfers.id,
          blockchain: energyFundings.blockchain,
        })
        .from(energyFundingTransfers)
        .innerJoin(energyFundings, eq(energyFundings.id, energyFundingTransfers.fundingId))
        .where(
          and(
            inArray(energyFundingTransfers.status, ACTIVE_EXECUTION_STATUSES),
            lt(energyFundingTransfers.createdAt, cutoff),
          ),
        )
        .limit(100),
    ])

    for (const row of staleSweeps) {
      await this.mq.send(
        SweepExecuteQueue.name,
        { transferId: row.transferId, blockchain: row.blockchain, checkAttempt: 1 },
        { singletonKey: `sweep:watchdog:${row.transferId}:${bucket}` },
      )
    }

    for (const row of staleEnergy) {
      await this.mq.send(
        EnergyFundExecuteQueue.name,
        { transferId: row.transferId, blockchain: row.blockchain, checkAttempt: 1 },
        { singletonKey: `energy:watchdog:${row.transferId}:${bucket}` },
      )
    }

    if (staleSweeps.length > 0 || staleEnergy.length > 0) {
      this.logger.warn({
        message: "Treasury watchdog re-enqueued stale transfers",
        reEnqueuedSweeps: staleSweeps.length,
        reEnqueuedEnergyFundings: staleEnergy.length,
      })
    }

    return {
      reEnqueuedSweeps: staleSweeps.length,
      reEnqueuedEnergyFundings: staleEnergy.length,
    }
  }

  async runAllForwardingCycles(): Promise<ForwardingBatchResult> {
    const rows = await this.database.db.select({ userId: userSettings.userId }).from(userSettings)

    let usersProcessed = 0
    let actionsCount = 0
    let errors = 0

    for (const row of rows) {
      try {
        const actions = await this.forwardingService.runForwardingCycle(row.userId)
        usersProcessed += 1
        actionsCount += actions.filter((a) => a.mode !== "skipped").length
      } catch (error) {
        errors += 1
        this.logger.error({
          message: "Forwarding cycle failed for user",
          userId: row.userId.toString(),
          error: ErrorService.serialize(error),
        })
      }
    }

    return { usersProcessed, actionsCount, errors }
  }

  @MQWork(TreasuryWatchdogQueue, { batchSize: 1 })
  async handleWatchdogJobs(jobs: Job<TreasuryWatchdogJobPayload>[]): Promise<void> {
    if (jobs.length > 0) {
      await this.runWatchdog()
    }
  }

  @MQWork(ForwardingCycleQueue, { batchSize: 1 })
  async handleForwardingCycleJobs(jobs: Job<ForwardingCycleJobPayload>[]): Promise<void> {
    if (jobs.length > 0) {
      await this.runAllForwardingCycles()
    }
  }

  async onApplicationBootstrap(): Promise<void> {
    if (Env.isTest()) {
      return
    }
    try {
      await this.mq.schedule(TreasuryWatchdogQueue.name, "*/2 * * * *", {})
      await this.mq.schedule(ForwardingCycleQueue.name, "*/5 * * * *", {})
      this.logger.log("Scheduled treasury watchdog (*/2m) and automatic forwarding cycle (*/5m)")
    } catch (error) {
      this.logger.error({
        message: "Failed to register treasury pg-boss schedules",
        error: ErrorService.serialize(error),
      })
    }
  }
}
