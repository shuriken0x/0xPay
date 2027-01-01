import { defineQueue, type MQ } from "@mq"

export interface WebhookDeliverJobPayload {
  readonly webhookId: string
}

export const WebhookDeliverQueue = defineQueue<WebhookDeliverJobPayload>("webhook.deliver")

export async function declareWebhookQueues(mq: MQ): Promise<void> {
  await mq.createQueue(WebhookDeliverQueue.name, {
    retryLimit: 0,
    deleteAfterSeconds: 60 * 60 * 24 * 3,
  })
}
