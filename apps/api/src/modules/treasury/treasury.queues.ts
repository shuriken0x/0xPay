import { defineQueue, type MQ } from "@mq"
import type { Blockchain } from "@share"

export interface SweepExecuteJobPayload {
  readonly transferId: string
  readonly blockchain: Blockchain
  readonly checkAttempt?: number
}

export interface EnergyFundExecuteJobPayload {
  readonly transferId: string
  readonly blockchain: Blockchain
  readonly checkAttempt?: number
}

export interface TreasuryWatchdogJobPayload {
  readonly triggeredAt?: string
}

export interface ForwardingCycleJobPayload {
  readonly triggeredAt?: string
}

export const SweepExecuteQueue = defineQueue<SweepExecuteJobPayload>("sweep.execute")
export const EnergyFundExecuteQueue = defineQueue<EnergyFundExecuteJobPayload>("energy-funding.execute")
export const TreasuryWatchdogQueue = defineQueue<TreasuryWatchdogJobPayload>("treasury.watchdog")
export const ForwardingCycleQueue = defineQueue<ForwardingCycleJobPayload>("treasury.forwarding-cycle")

export async function declareTreasuryQueues(mq: MQ): Promise<void> {
  await mq.createQueue(SweepExecuteQueue.name, {
    retryLimit: 3,
    retryDelay: 5,
    retryBackoff: true,
  })
  await mq.createQueue(EnergyFundExecuteQueue.name, {
    retryLimit: 3,
    retryDelay: 5,
    retryBackoff: true,
  })
  await mq.createQueue(TreasuryWatchdogQueue.name, {
    retryLimit: 1,
    retryDelay: 10,
  })
  await mq.createQueue(ForwardingCycleQueue.name, {
    retryLimit: 1,
    retryDelay: 10,
  })
}
