import { sql } from "drizzle-orm"
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  index,
  jsonb,
  numeric,
  pgTable,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core"
import { blockchainEnum, ledgerAccountKindEnum, ledgerTxTypeEnum, tokenEnum } from "./enums"
import { chargeWallets } from "./payments"
import { users } from "./users"

export const ledgerAccounts = pgTable(
  "ledger_accounts",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    code: varchar("code", { length: 180 }).notNull(),
    kind: ledgerAccountKindEnum("kind").notNull(),
    userId: bigint("user_id", { mode: "bigint" }).references(() => users.id, { onDelete: "cascade" }),
    walletId: bigint("wallet_id", { mode: "bigint" }).references(() => chargeWallets.id, { onDelete: "cascade" }),
    blockchain: blockchainEnum("blockchain").notNull(),
    token: tokenEnum("token").notNull(),
    balanceMinor: numeric("balance_minor", { precision: 78, scale: 0 }).notNull().default("0"),
    allowNegative: boolean("allow_negative").notNull().default(false),
    version: bigint("version", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("UQ_ledger_accounts_code").on(table.code),
    index("IDX_ledger_accounts_wallet").on(table.walletId, table.blockchain, table.token),
    index("IDX_ledger_accounts_user_asset").on(table.userId, table.blockchain, table.token),
    index("IDX_ledger_accounts_kind_asset").on(table.kind, table.blockchain, table.token),
    check("CHK_ledger_accounts_non_negative", sql`${table.allowNegative} = TRUE OR ${table.balanceMinor} >= 0`),
  ],
)

export const ledgerTransactions = pgTable(
  "ledger_transactions",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    idempotencyKey: varchar("idempotency_key", { length: 255 }).notNull(),
    type: ledgerTxTypeEnum("type").notNull(),
    reversesTxId: uuid("reverses_tx_id").references((): AnyPgColumn => ledgerTransactions.id, {
      onDelete: "restrict",
    }),
    referenceType: varchar("reference_type", { length: 64 }),
    referenceId: varchar("reference_id", { length: 128 }),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("UQ_ledger_transactions_idempotency_key").on(table.idempotencyKey),
    index("IDX_ledger_transactions_reference").on(table.referenceType, table.referenceId),
    index("IDX_ledger_transactions_reverses_tx_id")
      .on(table.reversesTxId)
      .where(sql`${table.reversesTxId} IS NOT NULL`),
    index("IDX_ledger_transactions_created_at").on(table.createdAt),
  ],
)

export const ledgerEntries = pgTable(
  "ledger_entries",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    txId: uuid("tx_id")
      .notNull()
      .references(() => ledgerTransactions.id, { onDelete: "restrict" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => ledgerAccounts.id, { onDelete: "restrict" }),
    blockchain: blockchainEnum("blockchain").notNull(),
    token: tokenEnum("token").notNull(),
    amountMinor: numeric("amount_minor", { precision: 78, scale: 0 }).notNull(),
    balanceAfterMinor: numeric("balance_after_minor", { precision: 78, scale: 0 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("IDX_ledger_entries_tx_id").on(table.txId),
    index("IDX_ledger_entries_account_created").on(table.accountId, table.createdAt),
    check("CHK_ledger_entries_non_zero", sql`${table.amountMinor} <> 0`),
  ],
)
