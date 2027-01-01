import { bigint, bigserial, boolean, index, json, jsonb, pgTable, timestamp, varchar } from "drizzle-orm/pg-core"
import type { Blockchain } from "../../blockchain.enum"
import { Role } from "../../entities/role.enum"
import type { SessionData } from "../../entities/session.entity"
import type { Token } from "../../token.enum"
import { roleEnum } from "./enums"

export type ForwardingRuleConfig = {
  enabled: boolean
  minWalletBalanceInUsd: string
  minTotalBalanceInUsd: string
  /** Optional fee-to-value guard: skip sweeping a wallet if estimated fee exceeds this percentage of wallet value. */
  maxFeePercent?: number
}

export type UserSettingsData = {
  coldWallets?: Partial<Record<Blockchain, string>>
  forwarding?: Partial<Record<Blockchain, Partial<Record<Token, ForwardingRuleConfig>>>>
}

export type GatewaySettingsData = {
  minTransferAmountInUsd: string
  maxTransferFeeCostInUsd: string
  defaultInvoiceLifetimeMinutes: number
  defaultInvoiceTolerancePercent: string
}

export const users = pgTable(
  "users",
  {
    id: bigserial("id", { mode: "bigint" }).primaryKey(),
    email: varchar("email", { length: 255 }).notNull().unique(),
    passwordHash: varchar("password_hash", { length: 255 }).notNull(),
    role: roleEnum("role").notNull().default(Role.Normal),
    banned: boolean("banned").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("IDX_users_role").on(table.role)],
)

export const userSettings = pgTable("user_settings", {
  userId: bigint("user_id", { mode: "bigint" })
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  data: jsonb("data").$type<UserSettingsData>().notNull().default({}),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
})

export const gatewaySettings = pgTable("gateway_settings", {
  id: varchar("id", { length: 32 }).primaryKey().default("default"),
  data: jsonb("data").$type<GatewaySettingsData>().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
})

/** Express session table managed by connect-pg-simple. */
export const sessions = pgTable(
  "session",
  {
    sid: varchar("sid").primaryKey(),
    sess: json("sess").$type<SessionData>().notNull(),
    expire: timestamp("expire", { precision: 6 }).notNull(),
  },
  (table) => [index("IDX_session_expire").on(table.expire)],
)
