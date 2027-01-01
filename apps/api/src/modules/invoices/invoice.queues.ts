import { defineQueue, type MQ } from "@mq"

export interface InvoiceExpireJobPayload {
  readonly chargeId: string
}

export const InvoiceExpireQueue = defineQueue<InvoiceExpireJobPayload>("invoice.expire")

export async function declareInvoiceQueues(mq: MQ): Promise<void> {
  await mq.createQueue(InvoiceExpireQueue.name, {
    retryLimit: 3,
    retryDelay: 5,
    retryBackoff: true,
  })
}
