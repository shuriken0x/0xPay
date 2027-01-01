import { sql } from "drizzle-orm"
import {
  bigint,
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core"
import { ChargeInvoiceStatus, DepositStatus } from "../../entities"
import {
  blockchainEnum,
  chargeInvoiceStatusEnum,
  chargeTypeEnum,
  depositStatusEnum,
  fiatCurrencyEnum,
  tokenEnum,
} from "./enums"
import { projects } from "./projects"
import { users } from "./users"

export const charges = pgTable(
  "charges",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    type: chargeTypeEnum("type").notNull(),
    reference: varchar("reference", { length: 255 }),
    memo: bigint("memo", { mode: "bigint" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    userId: bigint("user_id", { mode: "bigint" }).references(() => users.id, { onDelete: "cascade" }),
    special: boolean("special").notNull().default(false),
    meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("UQ_charges_memo")
      .on(table.memo)
      .where(sql`${table.memo} IS NOT NULL`),
    index("IDX_charges_project_id").on(table.projectId),
    index("IDX_charges_user_id").on(table.userId),
  ],
)

export const chargeWallets = pgTable(
  "charge_wallets",
  {
    id: bigserial("id", { mode: "bigint" }).primaryKey(),
    chargeId: uuid("charge_id")
      .notNull()
      .references(() => charges.id, { onDelete: "cascade" }),
    blockchain: blockchainEnum("blockchain").notNull(),
    address: varchar("address", { length: 255 }),
    derivationIndex: integer("derivation_index").notNull(),
    active: boolean("active").notNull().default(true),
    broken: boolean("broken").notNull().default(false),
    meta: jsonb("meta").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("IDX_charge_wallets_charge_id").on(table.chargeId),
    index("IDX_charge_wallets_active_address")
      .on(table.address, table.blockchain)
      .where(sql`${table.active} = TRUE AND ${table.address} IS NOT NULL`),
    uniqueIndex("UQ_charge_wallets_charge_blockchain").on(table.chargeId, table.blockchain),
  ],
)

export const chargeInvoices = pgTable(
  "charge_invoices",
  {
    chargeId: uuid("charge_id")
      .primaryKey()
      .references(() => charges.id, { onDelete: "cascade" }),
    token: tokenEnum("token").notNull(),
    blockchain: blockchainEnum("blockchain").notNull(),
    fiatCurrency: fiatCurrencyEnum("fiat_currency").notNull(),
    fiatPrice: numeric("fiat_price", { precision: 36, scale: 2 }).notNull(),
    cryptoPrice: numeric("crypto_price", { precision: 36, scale: 18 }).notNull(),
    vsCryptoRate: numeric("vs_crypto_rate", { precision: 28, scale: 18 }).notNull(),
    tolerancePercent: numeric("tolerance_percent", { precision: 5, scale: 2 }).notNull(),
    status: chargeInvoiceStatusEnum("status").notNull().default(ChargeInvoiceStatus.Pending),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("IDX_charge_invoices_expiring")
      .on(table.expiresAt)
      .where(sql`${table.status} IN ('pending', 'underpaid')`),
  ],
)

export const deposits = pgTable(
  "deposits",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    blockchain: blockchainEnum("blockchain").notNull(),
    txid: varchar("txid", { length: 256 }).notNull(),
    transferIndex: integer("transfer_index").notNull().default(0),
    walletId: bigint("wallet_id", { mode: "bigint" })
      .notNull()
      .references(() => chargeWallets.id, { onDelete: "cascade" }),
    userId: bigint("user_id", { mode: "bigint" }).references(() => users.id, { onDelete: "cascade" }),
    token: tokenEnum("token").notNull(),
    contract: varchar("contract", { length: 255 }),
    fromAddress: varchar("from_address", { length: 255 }),
    toAddress: varchar("to_address", { length: 255 }).notNull(),
    amountMinor: numeric("amount_minor", { precision: 78, scale: 0 }).notNull(),
    blockNumber: integer("block_number"),
    status: depositStatusEnum("status").notNull().default(DepositStatus.Pending),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    missingChecks: integer("missing_checks").notNull().default(0),
    utxoData: jsonb("utxo_data").$type<Record<string, unknown>[]>(),
    meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("UQ_deposits_identity").on(
      table.blockchain,
      table.txid,
      table.walletId,
      table.token,
      table.transferIndex,
    ),
    index("IDX_deposits_wallet_id").on(table.walletId),
    index("IDX_deposits_user_id")
      .on(table.userId)
      .where(sql`${table.userId} IS NOT NULL`),
    index("IDX_deposits_pending_chain_block")
      .on(table.blockchain, table.blockNumber)
      .where(sql`${table.status} = 'pending' AND ${table.blockNumber} IS NOT NULL`),
    index("IDX_deposits_created_at").on(table.createdAt),
  ],
)
