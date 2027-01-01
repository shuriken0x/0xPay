import { defineQueue, type MQ } from "@mq"
import type { Blockchain } from "@share"

export interface DepositConfirmJobPayload {
  readonly depositId: string
  readonly blockchain: Blockchain
  readonly checkAttempt?: number
}

export const DepositConfirmQueue = defineQueue<DepositConfirmJobPayload>("deposit.confirm")

export async function declareDepositQueues(mq: MQ): Promise<void> {
  await mq.createQueue(DepositConfirmQueue.name, {
    retryLimit: 3,
    retryDelay: 5,
    retryBackoff: true,
  })
}
