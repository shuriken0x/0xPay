import { sql } from "drizzle-orm"
import { bigint, index, integer, jsonb, pgTable, timestamp, uniqueIndex, uuid, varchar } from "drizzle-orm/pg-core"
import type { ChargeEvent, InvoiceEvent, WebhookType } from "../../entities"
import { users } from "./users"

export type ProjectInvoiceSettings = {
  tolerancePercent: number
  minPriceInUsd: number
}

export type ProjectWebhookSettings = {
  [WebhookType.Charge]?: {
    url: string
    events: ChargeEvent[]
  }
  [WebhookType.Invoice]?: {
    url: string
    events: InvoiceEvent[]
  }
}

export const projects = pgTable(
  "projects",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    name: varchar("name", { length: 64 }).notNull(),
    secret: varchar("secret", { length: 64 }).notNull(),
    invoice: jsonb("invoice").$type<ProjectInvoiceSettings>().notNull(),
    webhook: jsonb("webhook").$type<ProjectWebhookSettings>().notNull().default({}),
    userId: bigint("user_id", { mode: "bigint" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("IDX_projects_user_id").on(table.userId)],
)

export const apiIdempotencyKeys = pgTable(
  "api_idempotency_keys",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    scope: varchar("scope", { length: 64 }).notNull(),
    idempotencyKey: varchar("idempotency_key", { length: 255 }).notNull(),
    requestHash: varchar("request_hash", { length: 64 }).notNull(),
    responseStatus: integer("response_status").notNull(),
    responseBody: jsonb("response_body").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("UQ_api_idempotency_project_scope_key").on(table.projectId, table.scope, table.idempotencyKey),
  ],
)
