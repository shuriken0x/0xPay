import { sql } from "drizzle-orm"
import { index, integer, jsonb, pgTable, text, timestamp, uuid, varchar } from "drizzle-orm/pg-core"
import { WebhookStatus } from "../../entities"
import { webhookStatusEnum, webhookTypeEnum } from "./enums"
import { projects } from "./projects"

export const webhooks = pgTable(
  "webhooks",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    type: webhookTypeEnum("type").notNull(),
    event: varchar("event", { length: 128 }).notNull(),
    data: jsonb("data").$type<Record<string, unknown>>().notNull(),
    status: webhookStatusEnum("status").notNull().default(WebhookStatus.Pending),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    lastError: text("last_error"),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("IDX_webhooks_project_id").on(table.projectId),
    index("IDX_webhooks_pending")
      .on(table.status, table.nextAttemptAt)
      .where(sql`${table.status} IN ('pending', 'retrying', 'processing')`),
    index("IDX_webhooks_cleanup")
      .on(table.createdAt)
      .where(sql`${table.status} IN ('delivered', 'abandoned')`),
  ],
)

export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    webhookId: uuid("webhook_id")
      .notNull()
      .references(() => webhooks.id, { onDelete: "cascade" }),
    attempt: integer("attempt").notNull(),
    httpStatus: integer("http_status"),
    responseBody: text("response_body"),
    error: text("error"),
    durationMs: integer("duration_ms").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("IDX_webhook_deliveries_webhook_id").on(table.webhookId)],
)
