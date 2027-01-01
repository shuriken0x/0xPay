import { z } from "zod"
import { Blockchain } from "../blockchain.enum"
import { ChargeEvent, ChargeInvoiceStatus, InvoiceEvent, WebhookType } from "../entities"
import { FiatCurrency } from "../fiat-currency.enum"
import { Token } from "../token.enum"

const decimalStringSchema = z.string().regex(/^\d+(\.\d+)?$/, "Expected a non-negative decimal string")

export const createInvoiceSchema = z.object({
  token: z.enum(Token),
  blockchain: z.enum(Blockchain),
  price: z.object({
    amount: decimalStringSchema,
    currency: z.union([z.enum(FiatCurrency), z.enum(Token)]),
  }),
  reference: z.string().trim().max(255).nullable().default(null),
})
export type CreateInvoiceInput = z.output<typeof createInvoiceSchema>

export const createChargeSchema = z.object({
  reference: z.string().trim().max(255).nullable().default(null),
  blockchains: z
    .array(z.enum(Blockchain))
    .min(1)
    .refine((items) => new Set(items).size === items.length, {
      message: "Must be an array of unique blockchains",
    }),
})
export type CreateChargeInput = z.output<typeof createChargeSchema>

export const retrieveByIdSchema = z.object({
  id: z.uuid(),
})
export type RetrieveByIdInput = z.output<typeof retrieveByIdSchema>

const webhookUrlSchema = z
  .url({ protocol: /^https?$/, normalize: true })
  .trim()
  .max(512)

const uniqueStrings = <T extends string>(items: T[]): T[] => [...new Set(items)]

export const webhookSettingsSchema = z.object({
  [WebhookType.Charge]: z
    .object({
      events: z.array(z.enum(ChargeEvent)).transform(uniqueStrings),
      url: webhookUrlSchema,
    })
    .optional(),
  [WebhookType.Invoice]: z
    .object({
      events: z.array(z.enum(InvoiceEvent)).transform(uniqueStrings),
      url: webhookUrlSchema,
    })
    .optional(),
})
export type WebhookSettingsInput = z.output<typeof webhookSettingsSchema>

export type InvoiceTransactionStatus = "pending" | "confirmed" | "failed"

export interface InvoiceTransactionResponse {
  id: string
  txid: string
  amount: string
  status: InvoiceTransactionStatus
  detectedAt: string
}

export interface InvoiceResponse {
  id: string
  token: Token
  blockchain: Blockchain
  address: string
  status: ChargeInvoiceStatus
  rates: {
    vsFiat: string
    vsCrypto: string
  }
  pricing: {
    fiat: {
      amount: string
      currency: FiatCurrency
    }
    crypto: {
      amount: string
      currency: Token
    }
  }
  totals: {
    confirmed: string
    pending: string
    remaining: string
  }
  meta: {
    memo: string | null
    reference: string | null
    tolerancePercent: number
  }
  walletId: string
  txs: InvoiceTransactionResponse[]
  projectId: string
  expiresAt: string
  createdAt: string
}

export interface ChargeResponse {
  id: string
  reference: string | null
  memo: string | null
  addresses: Partial<Record<Blockchain, string>>
  projectId: string | null
  createdAt: string
}

export interface WebhookEnvelope<TData extends Record<string, unknown> = Record<string, unknown>> {
  id: string
  event: string
  data: TData
  attempt: number
  timestamp: string
}
