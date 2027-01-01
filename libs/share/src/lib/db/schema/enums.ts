import { pgEnum } from "drizzle-orm/pg-core"
import { Blockchain } from "../../blockchain.enum"
import {
  ChargeInvoiceStatus,
  ChargeType,
  DepositStatus,
  LedgerAccountKind,
  LedgerTxType,
  Role,
  TransferExecutionStatus,
  TransferStage,
  WebhookStatus,
  WebhookType,
} from "../../entities"
import { FiatCurrency } from "../../fiat-currency.enum"
import { Token } from "../../token.enum"

function enumValues<T extends Record<string, string>>(e: T): [T[keyof T], ...T[keyof T][]] {
  const values = Object.values(e) as [T[keyof T], ...T[keyof T][]]
  return values
}

export const blockchainEnum = pgEnum("blockchain_enum", enumValues(Blockchain))
export const tokenEnum = pgEnum("token_enum", enumValues(Token))
export const fiatCurrencyEnum = pgEnum("fiat_currency_enum", enumValues(FiatCurrency))
export const roleEnum = pgEnum("role_enum", enumValues(Role))

export const chargeTypeEnum = pgEnum("charge_type_enum", enumValues(ChargeType))
export const chargeInvoiceStatusEnum = pgEnum("charge_invoice_status_enum", enumValues(ChargeInvoiceStatus))
export const depositStatusEnum = pgEnum("deposit_status_enum", enumValues(DepositStatus))

export const transferStageEnum = pgEnum("transfer_stage_enum", enumValues(TransferStage))
export const transferExecutionStatusEnum = pgEnum("transfer_execution_status_enum", enumValues(TransferExecutionStatus))

export const webhookTypeEnum = pgEnum("webhook_type_enum", enumValues(WebhookType))
export const webhookStatusEnum = pgEnum("webhook_status_enum", enumValues(WebhookStatus))

export const ledgerAccountKindEnum = pgEnum("ledger_account_kind_enum", enumValues(LedgerAccountKind))
export const ledgerTxTypeEnum = pgEnum("ledger_tx_type_enum", enumValues(LedgerTxType))
