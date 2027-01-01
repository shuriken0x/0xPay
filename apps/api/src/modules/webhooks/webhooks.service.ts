import { MQ, MQWork } from "@mq"
import { Injectable, Logger } from "@nestjs/common"
import { ErrorCode } from "@share"
import { projects, webhookDeliveries, webhooks } from "@share/db/schema"
import { WebhookStatus, type WebhookType } from "@share/entities"
import { ErrorService } from "@share/errors"
import { type WebhookEnvelope } from "@share/schemas"
import { and, eq, inArray, sql } from "drizzle-orm"
import ms from "ms"
import crypto from "node:crypto"
import { fromDrizzle, type Job } from "pg-boss"
import { APIException } from "../../common/api"
import type { AppDatabase } from "../../db/client"
import { DatabaseService } from "../../db/database.service"
import { assertSafeWebhookUrl } from "./ssrf-guard"
import { computeWebhookSignature, WEBHOOK_SIGNATURE_HEADER } from "./webhook-signature"
import { WebhookDeliverQueue, type WebhookDeliverJobPayload } from "./webhook.queues"

export type WebhookTxExecutor = Pick<AppDatabase, "select" | "insert" | "update" | "execute">
export type WebhookRecord = typeof webhooks.$inferSelect

const BACKOFF_MIN_MS = ms("10s")
const BACKOFF_MAX_MS = ms("10m")
const ABANDON_AFTER_MS = ms("3d")
const REQUEST_TIMEOUT_MS = ms("15s")
const MAX_RESPONSE_BODY_CHARS = 2048

export function computeWebhookBackoffMs(attempt: number): number {
  const exponent = Math.max(0, attempt - 1)
  return Math.min(BACKOFF_MIN_MS * 2 ** exponent, BACKOFF_MAX_MS)
}

@Injectable()
export class WebhooksService {
  protected readonly logger = new Logger(WebhooksService.name)

  constructor(
    protected readonly database: DatabaseService,
    protected readonly mq: MQ,
  ) {}

  /**
   * Persists a webhook row and atomically enqueues its delivery job in pg-boss
   * within the caller's Drizzle transaction.
   */
  async enqueueInTx(
    tx: WebhookTxExecutor,
    params: {
      projectId: string
      type: WebhookType
      event: string
      data: Record<string, unknown>
    },
  ): Promise<WebhookRecord> {
    const [created] = await tx
      .insert(webhooks)
      .values({
        projectId: params.projectId,
        type: params.type,
        event: params.event,
        data: params.data,
        status: WebhookStatus.Pending,
        attempts: 0,
      })
      .returning()

    await this.mq.send(
      WebhookDeliverQueue.name,
      { webhookId: created.id },
      {
        db: fromDrizzle(tx as Parameters<typeof fromDrizzle>[0], sql),
        singletonKey: `webhook:${created.id}:1`,
      },
    )

    return created
  }

  /**
   * Atomically claims and executes one delivery attempt for a webhook, applying SSRF checks,
   * recording an audit row in `webhook_deliveries`, and scheduling exponential-backoff retries on failure.
   */
  async deliverOne(webhookId: string): Promise<void> {
    const [claimed] = await this.database.db
      .update(webhooks)
      .set({ status: WebhookStatus.Processing })
      .where(and(eq(webhooks.id, webhookId), inArray(webhooks.status, [WebhookStatus.Pending, WebhookStatus.Retrying])))
      .returning()

    if (!claimed) {
      return
    }

    const [project] = await this.database.db.select().from(projects).where(eq(projects.id, claimed.projectId)).limit(1)

    if (!project) {
      await this.database.db
        .update(webhooks)
        .set({ status: WebhookStatus.Abandoned, lastError: "Project not found" })
        .where(eq(webhooks.id, claimed.id))
      return
    }

    const config = project.webhook[claimed.type]
    const subscribedEvents = (config?.events ?? []) as string[]
    if (!config?.url || !subscribedEvents.includes(claimed.event)) {
      await this.database.db
        .update(webhooks)
        .set({
          status: WebhookStatus.Abandoned,
          lastError: "Project is not subscribed to this webhook event",
        })
        .where(eq(webhooks.id, claimed.id))
      return
    }

    const attempt = claimed.attempts + 1
    const envelope: WebhookEnvelope = {
      id: claimed.id,
      event: claimed.event,
      data: claimed.data,
      attempt,
      timestamp: claimed.createdAt.toISOString(),
    }

    const rawBody = Buffer.from(JSON.stringify(envelope), "utf8")
    const signature = computeWebhookSignature(rawBody, project.secret)

    const startedAt = Date.now()
    let httpStatus: number | null = null
    let responseBody: string | null = null
    let errorMessage: string | null = null
    let succeeded = false

    try {
      await assertSafeWebhookUrl(config.url)

      const response = await fetch(config.url, {
        method: "POST",
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          [WEBHOOK_SIGNATURE_HEADER]: signature,
        },
        body: rawBody,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })

      httpStatus = response.status
      const text = await response.text()
      responseBody = text.slice(0, MAX_RESPONSE_BODY_CHARS)
      succeeded = response.ok
      if (!succeeded) {
        errorMessage = `HTTP ${response.status}`
      }
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : String(error)
    }

    const durationMs = Date.now() - startedAt

    await this.database.db.transaction(async (tx) => {
      await tx.insert(webhookDeliveries).values({
        webhookId: claimed.id,
        attempt,
        httpStatus,
        responseBody,
        error: errorMessage,
        durationMs,
      })

      if (succeeded) {
        await tx
          .update(webhooks)
          .set({
            status: WebhookStatus.Delivered,
            attempts: attempt,
            nextAttemptAt: null,
            lastError: null,
            deliveredAt: new Date(),
          })
          .where(eq(webhooks.id, claimed.id))
        return
      }

      const ageMs = Date.now() - claimed.createdAt.getTime()
      if (ageMs >= ABANDON_AFTER_MS) {
        await tx
          .update(webhooks)
          .set({
            status: WebhookStatus.Abandoned,
            attempts: attempt,
            nextAttemptAt: null,
            lastError: errorMessage,
          })
          .where(eq(webhooks.id, claimed.id))
        return
      }

      const delayMs = computeWebhookBackoffMs(attempt)
      const nextAttemptAt = new Date(Date.now() + delayMs)

      await tx
        .update(webhooks)
        .set({
          status: WebhookStatus.Retrying,
          attempts: attempt,
          nextAttemptAt,
          lastError: errorMessage,
        })
        .where(eq(webhooks.id, claimed.id))

      await this.mq.send(
        WebhookDeliverQueue.name,
        { webhookId: claimed.id },
        {
          db: fromDrizzle(tx, sql),
          startAfter: nextAttemptAt,
          singletonKey: `webhook:${claimed.id}:${attempt + 1}`,
        },
      )
    })
  }

  /** Resets an abandoned or retrying webhook back to Pending and triggers immediate redelivery. */
  async replayWebhook(webhookId: string): Promise<{ webhookId: string; status: WebhookStatus }> {
    const [existing] = await this.database.db.select().from(webhooks).where(eq(webhooks.id, webhookId)).limit(1)
    if (!existing) {
      throw new APIException(ErrorCode.BUSINESS_ERROR, {
        statusCode: 404,
        title: "Not Found",
        detail: "Webhook not found",
      })
    }

    await this.database.db.transaction(async (tx) => {
      await tx
        .update(webhooks)
        .set({
          status: WebhookStatus.Pending,
          nextAttemptAt: null,
          lastError: null,
        })
        .where(eq(webhooks.id, existing.id))

      await this.mq.send(
        WebhookDeliverQueue.name,
        { webhookId: existing.id },
        {
          db: fromDrizzle(tx, sql),
          singletonKey: `webhook:replay:${existing.id}:${Date.now()}`,
        },
      )
    })

    await this.deliverOne(existing.id)
    const [after] = await this.database.db.select().from(webhooks).where(eq(webhooks.id, existing.id)).limit(1)
    return { webhookId: existing.id, status: after?.status ?? WebhookStatus.Pending }
  }

  /** Sends an immediate signed test webhook event to a project's configured endpoint for diagnostics. */
  async sendTestWebhook(projectId: string, type: WebhookType) {
    const [project] = await this.database.db.select().from(projects).where(eq(projects.id, projectId)).limit(1)
    if (!project) {
      throw new APIException(ErrorCode.BUSINESS_ERROR, {
        statusCode: 404,
        title: "Not Found",
        detail: "Project not found",
      })
    }

    const config = project.webhook[type]
    if (!config?.url) {
      throw new APIException(ErrorCode.BUSINESS_ERROR, `No ${type} webhook URL configured on this project`)
    }

    await assertSafeWebhookUrl(config.url)

    const envelope: WebhookEnvelope = {
      id: crypto.randomUUID(),
      event: `${type}:test`,
      data: { projectId: project.id, test: true },
      attempt: 1,
      timestamp: new Date().toISOString(),
    }

    const rawBody = Buffer.from(JSON.stringify(envelope), "utf8")
    const signature = computeWebhookSignature(rawBody, project.secret)
    const startedAt = Date.now()

    try {
      const response = await fetch(config.url, {
        method: "POST",
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          [WEBHOOK_SIGNATURE_HEADER]: signature,
        },
        body: rawBody,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
      const text = (await response.text()).slice(0, MAX_RESPONSE_BODY_CHARS)
      return {
        ok: response.ok,
        url: config.url,
        httpStatus: response.status,
        durationMs: Date.now() - startedAt,
        responseBody: text,
        signature,
        error: response.ok ? null : `HTTP ${response.status}`,
      }
    } catch (error) {
      return {
        ok: false,
        url: config.url,
        httpStatus: null,
        durationMs: Date.now() - startedAt,
        responseBody: null,
        signature,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }

  /**
   * Processes webhook jobs concurrently within each batch so one slow merchant endpoint
   * cannot head-of-line block webhook deliveries to other projects.
   */
  @MQWork(WebhookDeliverQueue, { batchSize: 10 })
  async handleDeliverJobs(jobs: Job<WebhookDeliverJobPayload>[]): Promise<void> {
    await Promise.allSettled(
      jobs.map(async (job) => {
        try {
          await this.deliverOne(job.data.webhookId)
        } catch (error) {
          this.logger.error({
            message: "Unexpected error delivering webhook",
            webhookId: job.data.webhookId,
            error: ErrorService.serialize(error),
          })
        }
      }),
    )
  }
}
