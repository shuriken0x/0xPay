import { sql } from "drizzle-orm"
import {
  bigint,
  bigserial,
  boolean,
  index,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uuid,
  varchar,
} from "drizzle-orm/pg-core"
import { TransferExecutionStatus, TransferStage } from "../../entities"
import { blockchainEnum, tokenEnum, transferExecutionStatusEnum, transferStageEnum } from "./enums"
import { chargeWallets } from "./payments"
import { users } from "./users"

export type BroadcastedTxPayload = {
  txid: string
  raw: string
  meta?: Record<string, unknown>
}

export type ConsolidatedWalletAllocation = {
  walletId: string
  amountMinor: string
  estimatedFeeMinor: string
}

export const energyFundings = pgTable(
  "energy_fundings",
  {
    id: bigserial("id", { mode: "bigint" }).primaryKey(),
    userId: bigint("user_id", { mode: "bigint" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    mainWalletId: bigint("main_wallet_id", { mode: "bigint" })
      .notNull()
      .references(() => chargeWallets.id, { onDelete: "restrict" }),
    blockchain: blockchainEnum("blockchain").notNull(),
    token: tokenEnum("token").notNull(),
    stage: transferStageEnum("stage").notNull().default(TransferStage.Created),
    targetAmountMinor: numeric("target_amount_minor", { precision: 78, scale: 0 }).notNull(),
    recipient: varchar("recipient", { length: 255 }).notNull(),
    startWithdrawalProcess: boolean("start_withdrawal_process").notNull().default(false),
    meta: jsonb("meta").$type<{ minWalletBalanceInUsd: string; maxFeePercent?: number }>().notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("IDX_energy_fundings_user_id").on(table.userId)],
)

export const energyFundingTransfers = pgTable(
  "energy_funding_transfers",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    fundingId: bigint("funding_id", { mode: "bigint" })
      .notNull()
      .references(() => energyFundings.id, { onDelete: "cascade" }),
    targetWalletId: bigint("target_wallet_id", { mode: "bigint" })
      .notNull()
      .references(() => chargeWallets.id, { onDelete: "restrict" }),
    amountMinor: numeric("amount_minor", { precision: 78, scale: 0 }).notNull(),
    estimatedFeeMinor: numeric("estimated_fee_minor", { precision: 78, scale: 0 }).notNull().default("0"),
    feeCostMinor: numeric("fee_cost_minor", { precision: 78, scale: 0 }).notNull().default("0"),
    status: transferExecutionStatusEnum("status").notNull().default(TransferExecutionStatus.Planned),
    tx: jsonb("tx").$type<BroadcastedTxPayload>(),
    errorMessage: text("error_message"),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("IDX_energy_funding_transfers_funding_id").on(table.fundingId)],
)

export const withdrawals = pgTable(
  "withdrawals",
  {
    id: bigserial("id", { mode: "bigint" }).primaryKey(),
    userId: bigint("user_id", { mode: "bigint" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    fundingId: bigint("funding_id", { mode: "bigint" }).references(() => energyFundings.id, {
      onDelete: "set null",
    }),
    blockchain: blockchainEnum("blockchain").notNull(),
    token: tokenEnum("token").notNull(),
    stage: transferStageEnum("stage").notNull().default(TransferStage.Created),
    recipient: varchar("recipient", { length: 255 }).notNull(),
    meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("IDX_withdrawals_user_id").on(table.userId)],
)

export const withdrawalTransfers = pgTable(
  "withdrawal_transfers",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    withdrawalId: bigint("withdrawal_id", { mode: "bigint" })
      .notNull()
      .references(() => withdrawals.id, { onDelete: "cascade" }),
    walletId: bigint("wallet_id", { mode: "bigint" })
      .notNull()
      .references(() => chargeWallets.id, { onDelete: "restrict" }),
    amountMinor: numeric("amount_minor", { precision: 78, scale: 0 }).notNull(),
    estimatedFeeMinor: numeric("estimated_fee_minor", { precision: 78, scale: 0 }).notNull().default("0"),
    actualFeeMinor: numeric("actual_fee_minor", { precision: 78, scale: 0 }),
    status: transferExecutionStatusEnum("status").notNull().default(TransferExecutionStatus.Planned),
    consolidationWallets: jsonb("consolidation_wallets").$type<ConsolidatedWalletAllocation[]>(),
    tx: jsonb("tx").$type<BroadcastedTxPayload>(),
    errorMessage: text("error_message"),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("IDX_withdrawal_transfers_withdrawal_id").on(table.withdrawalId)],
)

export const blockCursors = pgTable("block_cursors", {
  blockchain: blockchainEnum("blockchain").primaryKey(),
  lastIndexedHeight: bigint("last_indexed_height", { mode: "bigint" }).notNull(),
  lastIndexedHash: varchar("last_indexed_hash", { length: 256 }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
})
