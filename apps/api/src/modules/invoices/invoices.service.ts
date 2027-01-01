import { MQ, MQWork } from "@mq"
import { Injectable, Logger } from "@nestjs/common"
import { calculateInvoiceStatus, ErrorCode, FiatCurrency, isFiatCurrency, serializeInvoice, TokenService } from "@share"
import { chargeInvoices, charges, chargeWallets, deposits, projects } from "@share/db/schema"
import { ChargeInvoiceStatus, ChargeType, DepositStatus, InvoiceEvent, WebhookType } from "@share/entities"
import { ErrorService, NeverError } from "@share/errors"
import { Numeric } from "@share/numeric"
import type { CreateInvoiceInput, InvoiceResponse } from "@share/schemas"
import { and, eq, sql } from "drizzle-orm"
import ms from "ms"
import crypto from "node:crypto"
import { fromDrizzle, type Job } from "pg-boss"
import { APIException } from "../../common/api"
import type { AppDatabase } from "../../db/client"
import { DatabaseService } from "../../db/database.service"
import { DbHelpers } from "../../db/db-helpers"
import { AddressAllocatorService } from "../chains/chains.module"
import { CurrencyConverterService } from "../currency-converter/currency-converter.module"
import type { AuthenticatedProject } from "../projects"
import { WebhooksService } from "../webhooks"
import { InvoiceExpireQueue, type InvoiceExpireJobPayload } from "./invoice.queues"

export type InvoiceTxExecutor = Pick<AppDatabase, "select" | "insert" | "update" | "execute">

const DEFAULT_INVOICE_LIFETIME_MS = ms("1h")

function generateMemo(): bigint {
  return BigInt(crypto.randomInt(100_000_000, 2_147_483_647))
}

function statusToInvoiceEvent(status: ChargeInvoiceStatus): InvoiceEvent | null {
  switch (status) {
    case ChargeInvoiceStatus.Paid:
      return InvoiceEvent.Paid
    case ChargeInvoiceStatus.UnderPaid:
      return InvoiceEvent.UnderPaid
    case ChargeInvoiceStatus.OverPaid:
      return InvoiceEvent.OverPaid
    case ChargeInvoiceStatus.Expired:
      return InvoiceEvent.Expired
    case ChargeInvoiceStatus.Pending:
      return null
    default:
      throw new NeverError(status)
  }
}

@Injectable()
export class InvoicesService {
  protected readonly logger = new Logger(InvoicesService.name)

  constructor(
    protected readonly database: DatabaseService,
    protected readonly mq: MQ,
    protected readonly currencyConverter: CurrencyConverterService,
    protected readonly addressAllocator: AddressAllocatorService,
    protected readonly webhooksService: WebhooksService,
  ) {}

  async create(input: CreateInvoiceInput, project: AuthenticatedProject): Promise<InvoiceResponse> {
    if (!TokenService.isValidTokenAndBlockchainPair({ token: input.token, blockchain: input.blockchain })) {
      throw new APIException(ErrorCode.BUSINESS_ERROR, "Cannot create invoice based on data provided")
    }

    const requestedAmount = new Numeric(input.price.amount)
    if (requestedAmount.lte(0)) {
      throw new APIException(ErrorCode.BUSINESS_ERROR, "Provided price must be positive")
    }

    const fiatCurrency = isFiatCurrency(input.price.currency) ? input.price.currency : FiatCurrency.USD
    const fiatAmount = isFiatCurrency(input.price.currency)
      ? requestedAmount
      : this.currencyConverter.convert(requestedAmount, input.price.currency, fiatCurrency)

    const priceInUsd = this.currencyConverter.convert(fiatAmount, fiatCurrency, FiatCurrency.USD)
    const minPriceInUsd = new Numeric(project.invoice.minPriceInUsd)
    if (priceInUsd.lt(minPriceInUsd)) {
      throw new APIException(ErrorCode.BUSINESS_ERROR, "Provided price less than minimum allowed")
    }

    const vsCryptoRate = this.currencyConverter.getPrice(fiatCurrency, input.token)
    const cryptoAmount = isFiatCurrency(input.price.currency)
      ? fiatAmount.mul(vsCryptoRate)
      : this.currencyConverter.convert(requestedAmount, input.price.currency, input.token)

    const decimals = TokenService.getDecimals(input.token, input.blockchain)
    const cryptoPriceStr = cryptoAmount.toFixed(decimals, Numeric.ROUND_UP)
    const fiatPriceStr = fiatAmount.toFixed(2, Numeric.ROUND_HALF_UP)
    const tolerancePercentStr = new Numeric(project.invoice.tolerancePercent).toFixed(2)
    const expiresAt = new Date(Date.now() + DEFAULT_INVOICE_LIFETIME_MS)

    const chargeId = crypto.randomUUID()
    let created:
      | {
          charge: typeof charges.$inferSelect
          invoice: typeof chargeInvoices.$inferSelect
          wallet: typeof chargeWallets.$inferSelect
        }
      | undefined

    for (let attempt = 0; attempt < 5; attempt++) {
      const memo = generateMemo()
      try {
        created = await this.database.db.transaction(async (tx) => {
          const [charge] = await tx
            .insert(charges)
            .values({
              id: chargeId,
              type: ChargeType.Invoice,
              reference: input.reference ?? null,
              memo,
              projectId: project.id,
              userId: project.userId,
              special: false,
            })
            .returning()

          const allocated = await this.addressAllocator.allocate({
            blockchain: input.blockchain,
            chargeId: charge.id,
            derivationIndex: 0,
            memo: charge.memo,
          })

          const [wallet] = await tx
            .insert(chargeWallets)
            .values({
              chargeId: charge.id,
              blockchain: input.blockchain,
              address: allocated.address,
              derivationIndex: allocated.derivationIndex,
              active: true,
              broken: false,
            })
            .returning()

          const [invoice] = await tx
            .insert(chargeInvoices)
            .values({
              chargeId: charge.id,
              token: input.token,
              blockchain: input.blockchain,
              fiatCurrency,
              fiatPrice: fiatPriceStr,
              cryptoPrice: cryptoPriceStr,
              vsCryptoRate: vsCryptoRate.toFixed(18),
              tolerancePercent: tolerancePercentStr,
              status: ChargeInvoiceStatus.Pending,
              expiresAt,
            })
            .returning()

          await this.mq.send(
            InvoiceExpireQueue.name,
            { chargeId: charge.id },
            {
              db: fromDrizzle(tx, sql),
              startAfter: expiresAt,
              singletonKey: `invoice:expire:${charge.id}`,
            },
          )

          return { charge, invoice, wallet }
        })
        break
      } catch (error) {
        if (DbHelpers.isUniqueError(error) && attempt < 4) {
          continue
        }
        throw error
      }
    }

    if (!created) {
      throw new APIException(ErrorCode.INTERNAL_SERVER_ERROR, "Failed to allocate unique invoice memo")
    }

    return serializeInvoice({
      charge: created.charge,
      invoice: created.invoice,
      wallet: created.wallet,
      deposits: [],
    })
  }

  /**
   * Retrieves an invoice by UUID. Accessible publicly by UUID (hosted checkout) or with project Basic Auth.
   * When `projectId` is supplied, enforces ownership against that project.
   */
  async retrieve(id: string, projectId?: string): Promise<InvoiceResponse> {
    const [row] = await this.database.db
      .select({
        charge: charges,
        invoice: chargeInvoices,
        wallet: chargeWallets,
      })
      .from(charges)
      .innerJoin(chargeInvoices, eq(chargeInvoices.chargeId, charges.id))
      .innerJoin(chargeWallets, eq(chargeWallets.chargeId, charges.id))
      .where(eq(charges.id, id))
      .limit(1)

    if (!row || row.charge.type !== ChargeType.Invoice) {
      throw new APIException(ErrorCode.BUSINESS_ERROR, {
        statusCode: 404,
        detail: "Invoice not found",
      })
    }

    if (projectId && row.charge.projectId !== projectId) {
      throw new APIException(ErrorCode.ACCESS_DENIED, "Access denied")
    }

    const txRows = await this.database.db.select().from(deposits).where(eq(deposits.walletId, row.wallet.id))

    return serializeInvoice({
      charge: row.charge,
      invoice: row.invoice,
      wallet: row.wallet,
      deposits: txRows,
    })
  }

  /**
   * Re-evaluates invoice settlement state inside an existing Drizzle transaction
   * when a deposit is confirmed or reorged.
   */
  async processDepositSettlementInTx(
    tx: InvoiceTxExecutor,
    params: {
      chargeId: string
      deposit: typeof deposits.$inferSelect
      isReorg: boolean
    },
  ): Promise<ChargeInvoiceStatus | null> {
    const [invoice] = await tx
      .select()
      .from(chargeInvoices)
      .where(eq(chargeInvoices.chargeId, params.chargeId))
      .for("update")
      .limit(1)

    if (!invoice) {
      return null
    }

    const [charge] = await tx.select().from(charges).where(eq(charges.id, params.chargeId)).limit(1)
    if (!charge || !charge.projectId) {
      return invoice.status
    }

    // Expired invoices do not change status; non-reorg late deposits emit `invoice:payment:late` only if subscribed.
    if (invoice.status === ChargeInvoiceStatus.Expired) {
      if (!params.isReorg) {
        const [project] = await tx.select().from(projects).where(eq(projects.id, charge.projectId)).limit(1)
        const subscribed = project?.webhook[WebhookType.Invoice]?.events ?? []
        if (subscribed.includes(InvoiceEvent.LatePayment)) {
          const decimals = TokenService.getDecimals(params.deposit.token, params.deposit.blockchain)
          await this.webhooksService.enqueueInTx(tx, {
            projectId: charge.projectId,
            type: WebhookType.Invoice,
            event: InvoiceEvent.LatePayment,
            data: {
              id: charge.id,
              tx: {
                id: params.deposit.id,
                txid: params.deposit.txid,
                token: params.deposit.token,
                amount: TokenService.fromMinorUnits(params.deposit.amountMinor, {
                  token: params.deposit.token,
                  blockchain: params.deposit.blockchain,
                }).toFixed(decimals),
                blockchain: params.deposit.blockchain,
                detectedAt: params.deposit.createdAt.toISOString(),
              },
              meta: {
                reference: charge.reference,
              },
            },
          })
        }
      }
      return invoice.status
    }

    const confirmedDeposits = await tx
      .select({ amountMinor: deposits.amountMinor })
      .from(deposits)
      .where(
        and(
          eq(deposits.walletId, params.deposit.walletId),
          eq(deposits.token, invoice.token),
          eq(deposits.blockchain, invoice.blockchain),
          eq(deposits.status, DepositStatus.Confirmed),
        ),
      )

    const confirmedMinor = confirmedDeposits.reduce((sum, row) => sum + BigInt(row.amountMinor), 0n)
    const confirmedCrypto = TokenService.fromMinorUnits(confirmedMinor, {
      token: invoice.token,
      blockchain: invoice.blockchain,
    })

    const nextStatus = calculateInvoiceStatus({
      expectedCryptoAmount: invoice.cryptoPrice,
      confirmedCryptoAmount: confirmedCrypto,
      tolerancePercent: invoice.tolerancePercent,
    })

    if (nextStatus === invoice.status) {
      return invoice.status
    }

    await tx.update(chargeInvoices).set({ status: nextStatus }).where(eq(chargeInvoices.chargeId, invoice.chargeId))

    const event = statusToInvoiceEvent(nextStatus)
    if (event) {
      await this.webhooksService.enqueueInTx(tx, {
        projectId: charge.projectId,
        type: WebhookType.Invoice,
        event,
        data: {
          id: charge.id,
          meta: {
            reference: charge.reference,
          },
        },
      })
    }

    return nextStatus
  }

  /** Race-safely transitions an expired pending invoice to `expired` and enqueues `invoice:expired`. */
  async expireInvoice(chargeId: string, now = new Date()): Promise<boolean> {
    return this.database.db.transaction(async (tx) => {
      const [invoice] = await tx
        .select()
        .from(chargeInvoices)
        .where(eq(chargeInvoices.chargeId, chargeId))
        .for("update")
        .limit(1)

      if (!invoice || invoice.status !== ChargeInvoiceStatus.Pending || invoice.expiresAt > now) {
        return false
      }

      await tx
        .update(chargeInvoices)
        .set({ status: ChargeInvoiceStatus.Expired })
        .where(eq(chargeInvoices.chargeId, chargeId))

      const [charge] = await tx.select().from(charges).where(eq(charges.id, chargeId)).limit(1)
      if (charge?.projectId) {
        await this.webhooksService.enqueueInTx(tx, {
          projectId: charge.projectId,
          type: WebhookType.Invoice,
          event: InvoiceEvent.Expired,
          data: {
            id: charge.id,
            meta: {
              reference: charge.reference,
            },
          },
        })
      }

      return true
    })
  }

  @MQWork(InvoiceExpireQueue, { batchSize: 20 })
  async handleExpireJobs(jobs: Job<InvoiceExpireJobPayload>[]): Promise<void> {
    for (const job of jobs) {
      try {
        await this.expireInvoice(job.data.chargeId)
      } catch (error) {
        this.logger.error({
          message: "Failed to expire invoice",
          chargeId: job.data.chargeId,
          error: ErrorService.serialize(error),
        })
        throw error
      }
    }
  }
}
