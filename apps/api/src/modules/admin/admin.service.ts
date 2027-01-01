import { Injectable } from "@nestjs/common"
import {
  type Blockchain,
  createOffsetPaginationMeta,
  ErrorCode,
  FiatCurrency,
  OrderValue,
  type PaginatedResponse,
  type Token,
  TokenService,
} from "@share"
import {
  chargeInvoices,
  charges,
  chargeWallets,
  deposits,
  energyFundings,
  energyFundingTransfers,
  ledgerAccounts,
  ledgerTransactions,
  projects,
  webhookDeliveries,
  webhooks,
  withdrawals,
  withdrawalTransfers,
} from "@share/db/schema"
import {
  ChargeInvoiceStatus,
  ChargeType,
  DepositStatus,
  LedgerAccountKind,
  type LedgerTxType,
  TransferExecutionStatus,
  TransferStage,
  WebhookStatus,
  type WebhookType,
} from "@share/entities"
import { Numeric } from "@share/numeric"
import type { WebhookSettingsInput } from "@share/schemas"
import { and, asc, desc, eq, ilike, inArray, or, type SQL, sql } from "drizzle-orm"
import crypto from "node:crypto"
import { APIException } from "../../common/api"
import { DatabaseService } from "../../db/database.service"
import { CurrencyConverterService } from "../currency-converter/currency-converter.module"
import { LedgerService } from "../ledger"
import { ProjectsService } from "../projects"

export interface OffsetListQuery {
  page: number
  limit: number
  search?: string
  sortField?: string
  sortOrder?: OrderValue
}

function escapeIlike(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_")
}

function dir(order: OrderValue | undefined) {
  return order === OrderValue.ASC ? asc : desc
}

@Injectable()
export class AdminService {
  constructor(
    protected readonly database: DatabaseService,
    protected readonly ledgerService: LedgerService,
    protected readonly projectsService: ProjectsService,
    protected readonly currencyConverter: CurrencyConverterService,
  ) {}

  async getOverview(currency: FiatCurrency = FiatCurrency.USD) {
    await this.currencyConverter.ensurePlatformSettings()

    const now = new Date()
    const since24h = new Date(now.getTime() - 24 * 60 * 60 * 1000)
    const since48h = new Date(now.getTime() - 48 * 60 * 60 * 1000)
    const since7d = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)

    const [
      [projectStats],
      [invoiceStats],
      [chargeStats],
      [activeWalletCount],
      [depositStats],
      [webhookStats],
      [withdrawalStats],
      [fundingStats],
      integrity,
      walletAssetResult,
      inflowWindowsResult,
      dailySeriesResult,
    ] = await Promise.all([
      this.database.db
        .select({
          total: sql<number>`count(*)::int`,
          newLast7d: sql<number>`count(*) FILTER (WHERE ${projects.createdAt} >= ${since7d})::int`,
        })
        .from(projects),
      this.database.db
        .select({
          total: sql<number>`count(*)::int`,
          last24h: sql<number>`count(*) FILTER (WHERE ${charges.createdAt} >= ${since24h})::int`,
          prev24h: sql<number>`count(*) FILTER (WHERE ${charges.createdAt} >= ${since48h} AND ${charges.createdAt} < ${since24h})::int`,
          paidCount: sql<number>`count(*) FILTER (WHERE ${chargeInvoices.status} IN (${ChargeInvoiceStatus.Paid}, ${ChargeInvoiceStatus.OverPaid}))::int`,
        })
        .from(chargeInvoices)
        .innerJoin(charges, eq(charges.id, chargeInvoices.chargeId)),
      this.database.db
        .select({
          total: sql<number>`count(*)::int`,
          last24h: sql<number>`count(*) FILTER (WHERE ${charges.createdAt} >= ${since24h})::int`,
        })
        .from(charges)
        .where(eq(charges.type, ChargeType.Charge)),
      this.database.db
        .select({ count: sql<number>`count(*)::int` })
        .from(chargeWallets)
        .where(eq(chargeWallets.active, true)),
      this.database.db
        .select({
          total: sql<number>`count(*)::int`,
          last24h: sql<number>`count(*) FILTER (WHERE ${deposits.createdAt} >= ${since24h})::int`,
          prev24h: sql<number>`count(*) FILTER (WHERE ${deposits.createdAt} >= ${since48h} AND ${deposits.createdAt} < ${since24h})::int`,
          confirmedCount: sql<number>`count(*) FILTER (WHERE ${deposits.status} = ${DepositStatus.Confirmed})::int`,
          pendingCount: sql<number>`count(*) FILTER (WHERE ${deposits.status} = ${DepositStatus.Pending})::int`,
        })
        .from(deposits),
      this.database.db
        .select({
          total: sql<number>`count(*)::int`,
          last24h: sql<number>`count(*) FILTER (WHERE ${webhooks.createdAt} >= ${since24h})::int`,
          deliveredCount: sql<number>`count(*) FILTER (WHERE ${webhooks.status} = ${WebhookStatus.Delivered})::int`,
          retryingCount: sql<number>`count(*) FILTER (WHERE ${webhooks.status} = ${WebhookStatus.Retrying})::int`,
        })
        .from(webhooks),
      this.database.db
        .select({
          total: sql<number>`count(*)::int`,
          last24h: sql<number>`count(*) FILTER (WHERE ${withdrawals.createdAt} >= ${since24h})::int`,
          activeCount: sql<number>`count(*) FILTER (WHERE ${withdrawals.stage} IN (${TransferStage.Created}, ${TransferStage.InProcess}))::int`,
          finishedCount: sql<number>`count(*) FILTER (WHERE ${withdrawals.stage} = ${TransferStage.Finished})::int`,
        })
        .from(withdrawals),
      this.database.db
        .select({
          activeCount: sql<number>`count(*) FILTER (WHERE ${energyFundings.stage} IN (${TransferStage.Created}, ${TransferStage.InProcess}))::int`,
        })
        .from(energyFundings),
      this.ledgerService.auditIntegrity(),
      this.database.db.execute<{
        blockchain: Blockchain
        token: Token
        total_minor: string
        fiat_value: string
      }>(sql`
        WITH configuration AS MATERIALIZED (
          SELECT get_format_and_convert_configuration() AS cfg
        )
        SELECT
          la.blockchain,
          la.token,
          COALESCE(SUM(la.balance_minor), 0)::text AS total_minor,
          COALESCE(
            SUM(
              format_and_convert(
                la.balance_minor,
                la.token,
                la.blockchain,
                ${currency}::fiat_currency_enum,
                (SELECT cfg FROM configuration)
              )
            ),
            0
          )::numeric(36, 2)::text AS fiat_value
        FROM ledger_accounts la
        WHERE la.kind = ${LedgerAccountKind.WalletDeposit}::ledger_account_kind_enum
        GROUP BY la.blockchain, la.token
        ORDER BY fiat_value DESC
      `),
      this.database.db.execute<{
        inflow_24h: string
        inflow_prev_24h: string
      }>(sql`
        WITH configuration AS MATERIALIZED (
          SELECT get_format_and_convert_configuration() AS cfg
        )
        SELECT
          COALESCE(
            SUM(
              CASE WHEN d.created_at >= ${since24h} THEN
                format_and_convert(d.amount_minor, d.token, d.blockchain, ${currency}::fiat_currency_enum, (SELECT cfg FROM configuration))
              ELSE 0 END
            ),
            0
          )::numeric(36, 2)::text AS inflow_24h,
          COALESCE(
            SUM(
              CASE WHEN d.created_at >= ${since48h} AND d.created_at < ${since24h} THEN
                format_and_convert(d.amount_minor, d.token, d.blockchain, ${currency}::fiat_currency_enum, (SELECT cfg FROM configuration))
              ELSE 0 END
            ),
            0
          )::numeric(36, 2)::text AS inflow_prev_24h
        FROM deposits d
        WHERE d.status = ${DepositStatus.Confirmed}::deposit_status_enum
          AND d.created_at >= ${since48h}
      `),
      this.database.db.execute<{
        day: string
        fiat_value: string
      }>(sql`
        WITH configuration AS MATERIALIZED (
          SELECT get_format_and_convert_configuration() AS cfg
        ),
        days AS (
          SELECT generate_series(
            date_trunc('day', NOW() - INTERVAL '6 days'),
            date_trunc('day', NOW()),
            INTERVAL '1 day'
          ) AS day_bucket
        ),
        daily_inflow AS (
          SELECT
            date_trunc('day', d.created_at) AS day_bucket,
            SUM(
              format_and_convert(d.amount_minor, d.token, d.blockchain, ${currency}::fiat_currency_enum, (SELECT cfg FROM configuration))
            ) AS total_fiat
          FROM deposits d
          WHERE d.status = ${DepositStatus.Confirmed}::deposit_status_enum
            AND d.created_at >= date_trunc('day', NOW() - INTERVAL '6 days')
          GROUP BY date_trunc('day', d.created_at)
        )
        SELECT
          to_char(days.day_bucket, 'YYYY-MM-DD') AS day,
          COALESCE(daily_inflow.total_fiat, 0)::numeric(36, 2)::text AS fiat_value
        FROM days
        LEFT JOIN daily_inflow ON daily_inflow.day_bucket = days.day_bucket
        ORDER BY days.day_bucket ASC
      `),
    ])

    let totalFiat = new Numeric(0)
    const walletBalances = walletAssetResult.rows.map((row) => {
      totalFiat = totalFiat.add(row.fiat_value)
      return {
        blockchain: row.blockchain,
        token: row.token,
        balance: TokenService.fromMinorUnits(row.total_minor, {
          token: row.token,
          blockchain: row.blockchain,
        }).toString(),
        balanceMinor: row.total_minor,
        fiatValue: new Numeric(row.fiat_value).toFixed(2),
      }
    })

    const calcDeltaPct = (curr: number, prev: number): number => {
      if (prev === 0) return curr > 0 ? 100 : 0
      return Number((((curr - prev) / prev) * 100).toFixed(1))
    }

    const inflowRow = inflowWindowsResult.rows[0]
    const inflow24h = new Numeric(inflowRow?.inflow_24h ?? "0")
    const inflowPrev24h = new Numeric(inflowRow?.inflow_prev_24h ?? "0")
    const balanceDeltaPercent24h = inflowPrev24h.gt(0)
      ? Number(inflow24h.minus(inflowPrev24h).div(inflowPrev24h).mul(100).toFixed(1))
      : inflow24h.gt(0)
        ? 100
        : 0

    const invTotal = invoiceStats?.total ?? 0
    const invPaid = invoiceStats?.paidCount ?? 0
    const whTotal = webhookStats?.total ?? 0
    const whDelivered = webhookStats?.deliveredCount ?? 0

    return {
      currency,
      totalBalanceFiat: totalFiat.toFixed(2),
      counts: {
        projects: projectStats?.total ?? 0,
        invoices: invTotal,
        charges: chargeStats?.total ?? 0,
        deposits: depositStats?.total ?? 0,
        webhooks: whTotal,
        sweeps: withdrawalStats?.total ?? 0,
      },
      dynamics: {
        inflow24hFiat: inflow24h.toFixed(2),
        balanceDeltaPercent24h,
        dailyInflow7d: dailySeriesResult.rows.map((r) => ({
          day: r.day,
          fiat: new Numeric(r.fiat_value).toFixed(2),
        })),
        projects: {
          newLast7d: projectStats?.newLast7d ?? 0,
        },
        invoices: {
          last24h: invoiceStats?.last24h ?? 0,
          prev24h: invoiceStats?.prev24h ?? 0,
          deltaPercent24h: calcDeltaPct(invoiceStats?.last24h ?? 0, invoiceStats?.prev24h ?? 0),
          paidCount: invPaid,
          paidRatePercent: invTotal > 0 ? Math.round((invPaid / invTotal) * 100) : 0,
        },
        charges: {
          last24h: chargeStats?.last24h ?? 0,
          activeWallets: activeWalletCount?.count ?? 0,
        },
        deposits: {
          last24h: depositStats?.last24h ?? 0,
          prev24h: depositStats?.prev24h ?? 0,
          deltaPercent24h: calcDeltaPct(depositStats?.last24h ?? 0, depositStats?.prev24h ?? 0),
          confirmedCount: depositStats?.confirmedCount ?? 0,
          pendingCount: depositStats?.pendingCount ?? 0,
        },
        webhooks: {
          last24h: webhookStats?.last24h ?? 0,
          deliveredCount: whDelivered,
          retryingCount: webhookStats?.retryingCount ?? 0,
          deliveryRatePercent: whTotal > 0 ? Math.round((whDelivered / whTotal) * 100) : 0,
        },
        treasury: {
          sweepsLast24h: withdrawalStats?.last24h ?? 0,
          activeSweeps: withdrawalStats?.activeCount ?? 0,
          finishedSweeps: withdrawalStats?.finishedCount ?? 0,
          activeFundings: fundingStats?.activeCount ?? 0,
        },
      },
      ledgerIntegrity: {
        ok: integrity.ok,
        unbalancedCount: integrity.unbalancedTransactions.length,
        mismatchCount: integrity.balanceMismatches.length,
        negativeCount: integrity.negativeViolations.length,
      },
      walletBalances,
    }
  }

  async listProjects(query: OffsetListQuery): Promise<
    PaginatedResponse<{
      id: string
      name: string
      secretPreview: string
      invoice: { tolerancePercent: number; minPriceInUsd: number }
      webhook: Record<string, unknown>
      createdAt: string
    }>
  > {
    const conditions: SQL[] = []
    if (query.search?.trim()) {
      const pattern = `%${escapeIlike(query.search.trim())}%`
      conditions.push(or(ilike(projects.name, pattern), sql`${projects.id}::text ILIKE ${pattern}`)!)
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined
    const sortDir = dir(query.sortOrder)
    const orderExpr = query.sortField === "name" ? sortDir(projects.name) : sortDir(projects.createdAt)
    const offset = (query.page - 1) * query.limit

    const [[countRow], rows] = await Promise.all([
      this.database.db
        .select({ count: sql<number>`count(*)::int` })
        .from(projects)
        .where(whereClause),
      this.database.db
        .select()
        .from(projects)
        .where(whereClause)
        .orderBy(orderExpr, desc(projects.id))
        .limit(query.limit)
        .offset(offset),
    ])

    const items = rows.map((p) => ({
      id: p.id,
      name: p.name,
      secretPreview: `${p.secret.slice(0, 6)}...${p.secret.slice(-4)}`,
      invoice: p.invoice,
      webhook: p.webhook,
      createdAt: p.createdAt.toISOString(),
    }))

    return {
      items,
      meta: createOffsetPaginationMeta({
        itemCount: items.length,
        totalItems: countRow?.count ?? 0,
        page: query.page,
        limit: query.limit,
      }),
    }
  }

  async getProject(id: string) {
    const [p] = await this.database.db.select().from(projects).where(eq(projects.id, id)).limit(1)
    if (!p) {
      throw new APIException(ErrorCode.BUSINESS_ERROR, {
        statusCode: 404,
        title: "Not Found",
        detail: "Project not found",
      })
    }
    return {
      id: p.id,
      name: p.name,
      secretPreview: `${p.secret.slice(0, 6)}...${p.secret.slice(-4)}`,
      invoice: p.invoice,
      webhook: p.webhook,
      createdAt: p.createdAt.toISOString(),
    }
  }

  async updateProject(
    id: string,
    input: {
      name?: string
      tolerancePercent?: number
      minPriceInUsd?: number
      webhook?: WebhookSettingsInput
      rotateSecret?: boolean
    },
  ) {
    const [existing] = await this.database.db.select().from(projects).where(eq(projects.id, id)).limit(1)
    if (!existing) {
      throw new APIException(ErrorCode.BUSINESS_ERROR, {
        statusCode: 404,
        title: "Not Found",
        detail: "Project not found",
      })
    }

    const nextSecret = input.rotateSecret ? crypto.randomBytes(24).toString("hex") : undefined
    const nextInvoice = {
      tolerancePercent: input.tolerancePercent ?? existing.invoice.tolerancePercent,
      minPriceInUsd: input.minPriceInUsd ?? existing.invoice.minPriceInUsd,
    }

    const [updated] = await this.database.db
      .update(projects)
      .set({
        ...(input.name !== undefined ? { name: input.name } : {}),
        invoice: nextInvoice,
        ...(input.webhook !== undefined ? { webhook: input.webhook } : {}),
        ...(nextSecret !== undefined ? { secret: nextSecret } : {}),
      })
      .where(eq(projects.id, id))
      .returning()

    return {
      id: updated.id,
      name: updated.name,
      secretPreview: `${updated.secret.slice(0, 6)}...${updated.secret.slice(-4)}`,
      ...(nextSecret ? { secret: nextSecret } : {}),
      invoice: updated.invoice,
      webhook: updated.webhook,
      createdAt: updated.createdAt.toISOString(),
    }
  }

  async createProject(input: { name: string; userId: bigint; tolerancePercent?: number; minPriceInUsd?: number }) {
    const created = await this.projectsService.create({
      userId: input.userId,
      name: input.name,
      invoice: {
        tolerancePercent: input.tolerancePercent ?? 1,
        minPriceInUsd: input.minPriceInUsd ?? 1,
      },
    })
    return {
      id: created.id,
      name: created.name,
      secret: created.secret,
      secretPreview: `${created.secret.slice(0, 6)}...${created.secret.slice(-4)}`,
      invoice: created.invoice,
      webhook: created.webhook,
      createdAt: created.createdAt.toISOString(),
    }
  }

  async listInvoices(
    query: OffsetListQuery & { status?: ChargeInvoiceStatus; blockchain?: Blockchain; token?: Token },
  ) {
    const conditions: SQL[] = []
    if (query.status) conditions.push(eq(chargeInvoices.status, query.status))
    if (query.blockchain) conditions.push(eq(chargeInvoices.blockchain, query.blockchain))
    if (query.token) conditions.push(eq(chargeInvoices.token, query.token))
    if (query.search?.trim()) {
      const pattern = `%${escapeIlike(query.search.trim())}%`
      conditions.push(
        or(
          sql`${charges.id}::text ILIKE ${pattern}`,
          ilike(chargeWallets.address, pattern),
          ilike(charges.reference, pattern),
        )!,
      )
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined
    const sortDir = dir(query.sortOrder)
    const orderExpr =
      query.sortField === "expiresAt"
        ? sortDir(chargeInvoices.expiresAt)
        : query.sortField === "fiatAmount"
          ? sortDir(chargeInvoices.fiatPrice)
          : sortDir(charges.createdAt)
    const offset = (query.page - 1) * query.limit

    const [[countRow], rows] = await Promise.all([
      this.database.db
        .select({ count: sql<number>`count(*)::int` })
        .from(chargeInvoices)
        .innerJoin(charges, eq(charges.id, chargeInvoices.chargeId))
        .innerJoin(chargeWallets, eq(chargeWallets.chargeId, charges.id))
        .where(whereClause),
      this.database.db
        .select({
          charge: charges,
          invoice: chargeInvoices,
          wallet: chargeWallets,
        })
        .from(chargeInvoices)
        .innerJoin(charges, eq(charges.id, chargeInvoices.chargeId))
        .innerJoin(chargeWallets, eq(chargeWallets.chargeId, charges.id))
        .where(whereClause)
        .orderBy(orderExpr, desc(charges.id))
        .limit(query.limit)
        .offset(offset),
    ])

    const walletIds = rows.map((r) => r.wallet.id)
    const confirmedByWalletToken = new Map<string, bigint>()
    if (walletIds.length > 0) {
      const depositSums = await this.database.db
        .select({
          walletId: deposits.walletId,
          token: deposits.token,
          totalMinor: sql<string>`COALESCE(SUM(${deposits.amountMinor}), 0)::text`,
        })
        .from(deposits)
        .where(and(inArray(deposits.walletId, walletIds), eq(deposits.status, DepositStatus.Confirmed)))
        .groupBy(deposits.walletId, deposits.token)

      for (const row of depositSums) {
        confirmedByWalletToken.set(`${row.walletId}:${row.token}`, BigInt(row.totalMinor))
      }
    }

    const items = rows.map(({ charge, invoice, wallet }) => {
      const confirmedMinor = confirmedByWalletToken.get(`${wallet.id}:${invoice.token}`) ?? 0n
      const confirmedCrypto = TokenService.fromMinorUnits(confirmedMinor, {
        token: invoice.token,
        blockchain: invoice.blockchain,
      })
      const requiredCrypto = new Numeric(invoice.cryptoPrice)
      const vsFiatRate = new Numeric(invoice.vsCryptoRate).gt(0)
        ? new Numeric(1).div(invoice.vsCryptoRate)
        : new Numeric(0)
      const paidRatio = requiredCrypto.gt(0) ? confirmedCrypto.mul(100).div(requiredCrypto).toNumber() : 0
      const paidPercent = paidRatio > 100 && paidRatio - 100 <= 0.1 ? 100 : Number(paidRatio.toFixed(2))

      return {
        id: charge.id,
        projectId: charge.projectId,
        blockchain: invoice.blockchain,
        token: invoice.token,
        address: wallet.address,
        status: invoice.status,
        fiatAmount: new Numeric(invoice.fiatPrice).toFixed(2),
        fiatCurrency: invoice.fiatCurrency,
        cryptoAmount: requiredCrypto.toDecimalPlaces(8, Numeric.ROUND_UP).toString(),
        confirmedCryptoAmount: confirmedCrypto.toDecimalPlaces(8, Numeric.ROUND_DOWN).toString(),
        vsFiatRate: vsFiatRate.toDecimalPlaces(2).toString(),
        paidPercent,
        reference: charge.reference,
        expiresAt: invoice.expiresAt.toISOString(),
        createdAt: charge.createdAt.toISOString(),
      }
    })

    return {
      items,
      meta: createOffsetPaginationMeta({
        itemCount: items.length,
        totalItems: countRow?.count ?? 0,
        page: query.page,
        limit: query.limit,
      }),
    }
  }

  async listCharges(query: OffsetListQuery) {
    const conditions: SQL[] = [eq(charges.type, ChargeType.Charge)]
    if (query.search?.trim()) {
      const pattern = `%${escapeIlike(query.search.trim())}%`
      conditions.push(
        or(
          sql`${charges.id}::text ILIKE ${pattern}`,
          ilike(charges.reference, pattern),
          sql`${charges.memo}::text ILIKE ${pattern}`,
        )!,
      )
    }

    const whereClause = and(...conditions)
    const sortDir = dir(query.sortOrder)
    const offset = (query.page - 1) * query.limit

    const [[countRow], chargeRows] = await Promise.all([
      this.database.db
        .select({ count: sql<number>`count(*)::int` })
        .from(charges)
        .where(whereClause),
      this.database.db
        .select()
        .from(charges)
        .where(whereClause)
        .orderBy(sortDir(charges.createdAt), desc(charges.id))
        .limit(query.limit)
        .offset(offset),
    ])

    const items = []
    for (const charge of chargeRows) {
      const wallets = await this.database.db
        .select({ blockchain: chargeWallets.blockchain, address: chargeWallets.address })
        .from(chargeWallets)
        .where(eq(chargeWallets.chargeId, charge.id))
      items.push({
        id: charge.id,
        projectId: charge.projectId,
        reference: charge.reference,
        memo: charge.memo?.toString() ?? null,
        wallets,
        createdAt: charge.createdAt.toISOString(),
      })
    }

    return {
      items,
      meta: createOffsetPaginationMeta({
        itemCount: items.length,
        totalItems: countRow?.count ?? 0,
        page: query.page,
        limit: query.limit,
      }),
    }
  }

  async listLedgerAccounts(
    query: OffsetListQuery & { kind?: LedgerAccountKind; blockchain?: Blockchain; token?: Token },
  ) {
    const conditions: SQL[] = []
    if (query.kind) conditions.push(eq(ledgerAccounts.kind, query.kind))
    if (query.blockchain) conditions.push(eq(ledgerAccounts.blockchain, query.blockchain))
    if (query.token) conditions.push(eq(ledgerAccounts.token, query.token))
    if (query.search?.trim()) {
      const pattern = `%${escapeIlike(query.search.trim())}%`
      conditions.push(or(ilike(ledgerAccounts.code, pattern), sql`${ledgerAccounts.id}::text ILIKE ${pattern}`)!)
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined
    const sortDir = dir(query.sortOrder)
    const orderExpr =
      query.sortField === "balanceMinor"
        ? sortDir(ledgerAccounts.balanceMinor)
        : query.sortField === "code"
          ? sortDir(ledgerAccounts.code)
          : sortDir(ledgerAccounts.updatedAt)
    const offset = (query.page - 1) * query.limit

    const [[countRow], rows] = await Promise.all([
      this.database.db
        .select({ count: sql<number>`count(*)::int` })
        .from(ledgerAccounts)
        .where(whereClause),
      this.database.db
        .select()
        .from(ledgerAccounts)
        .where(whereClause)
        .orderBy(orderExpr, desc(ledgerAccounts.id))
        .limit(query.limit)
        .offset(offset),
    ])

    const items = rows.map((a) => ({
      id: a.id,
      code: a.code,
      kind: a.kind,
      blockchain: a.blockchain,
      token: a.token,
      balance: TokenService.fromMinorUnits(a.balanceMinor, {
        token: a.token,
        blockchain: a.blockchain,
      }).toString(),
      balanceMinor: a.balanceMinor,
      allowNegative: a.allowNegative,
      version: a.version.toString(),
      updatedAt: a.updatedAt.toISOString(),
      createdAt: a.createdAt.toISOString(),
    }))

    return {
      items,
      meta: createOffsetPaginationMeta({
        itemCount: items.length,
        totalItems: countRow?.count ?? 0,
        page: query.page,
        limit: query.limit,
      }),
    }
  }

  async listLedgerTransactions(query: OffsetListQuery & { type?: LedgerTxType }) {
    const conditions: SQL[] = []
    if (query.type) conditions.push(eq(ledgerTransactions.type, query.type))
    if (query.search?.trim()) {
      const pattern = `%${escapeIlike(query.search.trim())}%`
      conditions.push(
        or(
          sql`${ledgerTransactions.id}::text ILIKE ${pattern}`,
          ilike(ledgerTransactions.idempotencyKey, pattern),
          ilike(ledgerTransactions.referenceId, pattern),
        )!,
      )
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined
    const sortDir = dir(query.sortOrder)
    const offset = (query.page - 1) * query.limit

    const [[countRow], rows] = await Promise.all([
      this.database.db
        .select({ count: sql<number>`count(*)::int` })
        .from(ledgerTransactions)
        .where(whereClause),
      this.database.db
        .select()
        .from(ledgerTransactions)
        .where(whereClause)
        .orderBy(sortDir(ledgerTransactions.createdAt), desc(ledgerTransactions.id))
        .limit(query.limit)
        .offset(offset),
    ])

    const items = rows.map((t) => ({
      id: t.id,
      idempotencyKey: t.idempotencyKey,
      type: t.type,
      reversesTxId: t.reversesTxId,
      referenceType: t.referenceType,
      referenceId: t.referenceId,
      createdAt: t.createdAt.toISOString(),
    }))

    return {
      items,
      meta: createOffsetPaginationMeta({
        itemCount: items.length,
        totalItems: countRow?.count ?? 0,
        page: query.page,
        limit: query.limit,
      }),
    }
  }

  async listWebhooks(query: OffsetListQuery & { status?: WebhookStatus; type?: WebhookType }) {
    const conditions: SQL[] = []
    if (query.status) conditions.push(eq(webhooks.status, query.status))
    if (query.type) conditions.push(eq(webhooks.type, query.type))
    if (query.search?.trim()) {
      const pattern = `%${escapeIlike(query.search.trim())}%`
      conditions.push(
        or(
          sql`${webhooks.id}::text ILIKE ${pattern}`,
          ilike(webhooks.event, pattern),
          ilike(webhooks.lastError, pattern),
        )!,
      )
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined
    const sortDir = dir(query.sortOrder)
    const orderExpr = query.sortField === "attempts" ? sortDir(webhooks.attempts) : sortDir(webhooks.createdAt)
    const offset = (query.page - 1) * query.limit

    const [[countRow], rows] = await Promise.all([
      this.database.db
        .select({ count: sql<number>`count(*)::int` })
        .from(webhooks)
        .where(whereClause),
      this.database.db
        .select()
        .from(webhooks)
        .where(whereClause)
        .orderBy(orderExpr, desc(webhooks.id))
        .limit(query.limit)
        .offset(offset),
    ])

    const items = rows.map((w) => ({
      id: w.id,
      projectId: w.projectId,
      type: w.type,
      event: w.event,
      status: w.status,
      attempts: w.attempts,
      lastError: w.lastError,
      deliveredAt: w.deliveredAt ? w.deliveredAt.toISOString() : null,
      createdAt: w.createdAt.toISOString(),
    }))

    return {
      items,
      meta: createOffsetPaginationMeta({
        itemCount: items.length,
        totalItems: countRow?.count ?? 0,
        page: query.page,
        limit: query.limit,
      }),
    }
  }

  async listDeposits(query: OffsetListQuery & { status?: DepositStatus; blockchain?: Blockchain; token?: Token }) {
    const conditions: SQL[] = []
    if (query.status) conditions.push(eq(deposits.status, query.status))
    if (query.blockchain) conditions.push(eq(deposits.blockchain, query.blockchain))
    if (query.token) conditions.push(eq(deposits.token, query.token))
    if (query.search?.trim()) {
      const pattern = `%${escapeIlike(query.search.trim())}%`
      conditions.push(
        or(
          sql`${deposits.id}::text ILIKE ${pattern}`,
          ilike(deposits.txid, pattern),
          ilike(deposits.toAddress, pattern),
        )!,
      )
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined
    const sortDir = dir(query.sortOrder)
    const orderExpr = query.sortField === "blockNumber" ? sortDir(deposits.blockNumber) : sortDir(deposits.createdAt)
    const offset = (query.page - 1) * query.limit

    const [[countRow], rows] = await Promise.all([
      this.database.db
        .select({ count: sql<number>`count(*)::int` })
        .from(deposits)
        .where(whereClause),
      this.database.db
        .select()
        .from(deposits)
        .where(whereClause)
        .orderBy(orderExpr, desc(deposits.id))
        .limit(query.limit)
        .offset(offset),
    ])

    const items = rows.map((d) => ({
      id: d.id,
      blockchain: d.blockchain,
      token: d.token,
      txid: d.txid,
      fromAddress: d.fromAddress,
      toAddress: d.toAddress,
      amount: TokenService.fromMinorUnits(d.amountMinor, { token: d.token, blockchain: d.blockchain }).toString(),
      amountMinor: d.amountMinor,
      blockNumber: d.blockNumber,
      status: d.status,
      confirmedAt: d.confirmedAt ? d.confirmedAt.toISOString() : null,
      createdAt: d.createdAt.toISOString(),
    }))

    return {
      items,
      meta: createOffsetPaginationMeta({
        itemCount: items.length,
        totalItems: countRow?.count ?? 0,
        page: query.page,
        limit: query.limit,
      }),
    }
  }

  async listWebhookDeliveries(webhookId: string) {
    const rows = await this.database.db
      .select()
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.webhookId, webhookId))
      .orderBy(desc(webhookDeliveries.attempt))
      .limit(50)

    return rows.map((r) => ({
      id: r.id.toString(),
      webhookId: r.webhookId,
      attempt: r.attempt,
      httpStatus: r.httpStatus,
      responseBody: r.responseBody,
      error: r.error,
      durationMs: r.durationMs,
      createdAt: r.createdAt.toISOString(),
    }))
  }

  async listEnergyFundings(query: OffsetListQuery & { stage?: TransferStage; blockchain?: Blockchain }) {
    const conditions: SQL[] = []
    if (query.stage) conditions.push(eq(energyFundings.stage, query.stage))
    if (query.blockchain) conditions.push(eq(energyFundings.blockchain, query.blockchain))
    if (query.search?.trim()) {
      const pattern = `%${escapeIlike(query.search.trim())}%`
      conditions.push(or(sql`${energyFundings.id}::text ILIKE ${pattern}`, ilike(energyFundings.recipient, pattern))!)
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined
    const sortDir = dir(query.sortOrder)
    const offset = (query.page - 1) * query.limit

    const [[countRow], rows] = await Promise.all([
      this.database.db
        .select({ count: sql<number>`count(*)::int` })
        .from(energyFundings)
        .where(whereClause),
      this.database.db
        .select()
        .from(energyFundings)
        .where(whereClause)
        .orderBy(sortDir(energyFundings.createdAt), desc(energyFundings.id))
        .limit(query.limit)
        .offset(offset),
    ])

    const fundingIds = rows.map((f) => f.id)
    const mainWalletIds = [...new Set(rows.map((f) => f.mainWalletId))]

    const [transferRows, mainWalletRows] = await Promise.all([
      fundingIds.length > 0
        ? this.database.db
            .select({
              transfer: energyFundingTransfers,
              targetAddress: chargeWallets.address,
            })
            .from(energyFundingTransfers)
            .leftJoin(chargeWallets, eq(chargeWallets.id, energyFundingTransfers.targetWalletId))
            .where(inArray(energyFundingTransfers.fundingId, fundingIds))
            .orderBy(asc(energyFundingTransfers.createdAt), asc(energyFundingTransfers.id))
        : Promise.resolve([]),
      mainWalletIds.length > 0
        ? this.database.db
            .select({ id: chargeWallets.id, address: chargeWallets.address })
            .from(chargeWallets)
            .where(inArray(chargeWallets.id, mainWalletIds))
        : Promise.resolve([]),
    ])

    const mainAddressById = new Map<bigint, string | null>(mainWalletRows.map((w) => [w.id, w.address]))
    const transfersByFundingId = new Map<
      bigint,
      Array<{ transfer: typeof energyFundingTransfers.$inferSelect; targetAddress: string | null }>
    >()
    for (const row of transferRows) {
      const list = transfersByFundingId.get(row.transfer.fundingId) ?? []
      list.push(row)
      transfersByFundingId.set(row.transfer.fundingId, list)
    }

    const items = rows.map((f) => {
      const nativeToken = TokenService.getNativeToken(f.blockchain)
      const fmtNative = (minor: string | bigint) =>
        TokenService.fromMinorUnits(minor, { token: nativeToken, blockchain: f.blockchain })
          .toDecimalPlaces(8, Numeric.ROUND_DOWN)
          .toString()

      const children = transfersByFundingId.get(f.id) ?? []
      let totalAmountMinor = 0n
      let totalFeeMinor = 0n
      let completedCount = 0
      let failedCount = 0

      const transfers = children.map(({ transfer: t, targetAddress }) => {
        totalAmountMinor += BigInt(t.amountMinor)
        const effectiveFee = BigInt(t.feeCostMinor) > 0n ? BigInt(t.feeCostMinor) : BigInt(t.estimatedFeeMinor)
        totalFeeMinor += effectiveFee
        if (t.status === TransferExecutionStatus.Completed) completedCount += 1
        if (t.status === TransferExecutionStatus.Failed) failedCount += 1

        return {
          id: t.id,
          targetWalletId: t.targetWalletId.toString(),
          targetAddress: targetAddress ?? null,
          amount: fmtNative(t.amountMinor),
          estimatedFee: fmtNative(t.estimatedFeeMinor),
          actualFee: BigInt(t.feeCostMinor) > 0n ? fmtNative(t.feeCostMinor) : null,
          status: t.status,
          txid: t.tx?.txid ?? null,
          errorMessage: t.errorMessage,
          finishedAt: t.finishedAt ? t.finishedAt.toISOString() : null,
          createdAt: t.createdAt.toISOString(),
        }
      })

      return {
        id: f.id.toString(),
        blockchain: f.blockchain,
        token: f.token,
        nativeToken,
        stage: f.stage,
        mainWalletId: f.mainWalletId.toString(),
        mainWalletAddress: mainAddressById.get(f.mainWalletId) ?? null,
        recipient: f.recipient,
        targetAmount: fmtNative(f.targetAmountMinor),
        totalAmount: fmtNative(totalAmountMinor),
        totalFee: fmtNative(totalFeeMinor),
        transfersCount: transfers.length,
        completedCount,
        failedCount,
        startWithdrawalProcess: f.startWithdrawalProcess,
        finishedAt: f.finishedAt ? f.finishedAt.toISOString() : null,
        createdAt: f.createdAt.toISOString(),
        transfers,
      }
    })

    return {
      items,
      meta: createOffsetPaginationMeta({
        itemCount: items.length,
        totalItems: countRow?.count ?? 0,
        page: query.page,
        limit: query.limit,
      }),
    }
  }

  async listWithdrawals(query: OffsetListQuery & { stage?: TransferStage; blockchain?: Blockchain }) {
    const conditions: SQL[] = []
    if (query.stage) conditions.push(eq(withdrawals.stage, query.stage))
    if (query.blockchain) conditions.push(eq(withdrawals.blockchain, query.blockchain))
    if (query.search?.trim()) {
      const pattern = `%${escapeIlike(query.search.trim())}%`
      conditions.push(or(sql`${withdrawals.id}::text ILIKE ${pattern}`, ilike(withdrawals.recipient, pattern))!)
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined
    const sortDir = dir(query.sortOrder)
    const offset = (query.page - 1) * query.limit

    const [[countRow], rows] = await Promise.all([
      this.database.db
        .select({ count: sql<number>`count(*)::int` })
        .from(withdrawals)
        .where(whereClause),
      this.database.db
        .select()
        .from(withdrawals)
        .where(whereClause)
        .orderBy(sortDir(withdrawals.createdAt), desc(withdrawals.id))
        .limit(query.limit)
        .offset(offset),
    ])

    const withdrawalIds = rows.map((w) => w.id)
    const transferRows =
      withdrawalIds.length > 0
        ? await this.database.db
            .select({
              transfer: withdrawalTransfers,
              walletAddress: chargeWallets.address,
            })
            .from(withdrawalTransfers)
            .leftJoin(chargeWallets, eq(chargeWallets.id, withdrawalTransfers.walletId))
            .where(inArray(withdrawalTransfers.withdrawalId, withdrawalIds))
            .orderBy(asc(withdrawalTransfers.createdAt), asc(withdrawalTransfers.id))
        : []

    // Also resolve addresses for consolidated UTXO source wallets in one batched query
    const consolidatedIds = new Set<bigint>()
    for (const row of transferRows) {
      for (const alloc of row.transfer.consolidationWallets ?? []) {
        consolidatedIds.add(BigInt(alloc.walletId))
      }
    }
    const consolidatedWallets =
      consolidatedIds.size > 0
        ? await this.database.db
            .select({ id: chargeWallets.id, address: chargeWallets.address })
            .from(chargeWallets)
            .where(inArray(chargeWallets.id, [...consolidatedIds]))
        : []
    const addressByWalletId = new Map<string, string | null>(
      consolidatedWallets.map((w) => [w.id.toString(), w.address]),
    )

    const transfersByWithdrawalId = new Map<
      bigint,
      Array<{ transfer: typeof withdrawalTransfers.$inferSelect; walletAddress: string | null }>
    >()
    for (const row of transferRows) {
      const list = transfersByWithdrawalId.get(row.transfer.withdrawalId) ?? []
      list.push(row)
      transfersByWithdrawalId.set(row.transfer.withdrawalId, list)
    }

    const items = rows.map((w) => {
      const nativeToken = TokenService.getNativeToken(w.blockchain)
      const fmtToken = (minor: string | bigint) =>
        TokenService.fromMinorUnits(minor, { token: w.token, blockchain: w.blockchain })
          .toDecimalPlaces(8, Numeric.ROUND_DOWN)
          .toString()
      const fmtNative = (minor: string | bigint) =>
        TokenService.fromMinorUnits(minor, { token: nativeToken, blockchain: w.blockchain })
          .toDecimalPlaces(8, Numeric.ROUND_DOWN)
          .toString()

      const children = transfersByWithdrawalId.get(w.id) ?? []
      let totalAmountMinor = 0n
      let totalFeeMinor = 0n
      let completedCount = 0
      let failedCount = 0
      let isConsolidated = false

      const transfers = children.map(({ transfer: t, walletAddress }) => {
        totalAmountMinor += BigInt(t.amountMinor)
        const effectiveFee = t.actualFeeMinor ? BigInt(t.actualFeeMinor) : BigInt(t.estimatedFeeMinor)
        totalFeeMinor += effectiveFee
        if (t.status === TransferExecutionStatus.Completed) completedCount += 1
        if (t.status === TransferExecutionStatus.Failed) failedCount += 1

        const consolidation = (t.consolidationWallets ?? []).map((alloc) => ({
          walletId: alloc.walletId,
          address: addressByWalletId.get(alloc.walletId) ?? null,
          amount: fmtToken(alloc.amountMinor),
          estimatedFee: fmtNative(alloc.estimatedFeeMinor),
        }))
        if (consolidation.length > 1) {
          isConsolidated = true
        }

        return {
          id: t.id,
          walletId: t.walletId.toString(),
          walletAddress: walletAddress ?? null,
          amount: fmtToken(t.amountMinor),
          estimatedFee: fmtNative(t.estimatedFeeMinor),
          actualFee: t.actualFeeMinor ? fmtNative(t.actualFeeMinor) : null,
          status: t.status,
          txid: t.tx?.txid ?? null,
          consolidationWallets: consolidation,
          errorMessage: t.errorMessage,
          finishedAt: t.finishedAt ? t.finishedAt.toISOString() : null,
          createdAt: t.createdAt.toISOString(),
        }
      })

      return {
        id: w.id.toString(),
        fundingId: w.fundingId ? w.fundingId.toString() : null,
        blockchain: w.blockchain,
        token: w.token,
        nativeToken,
        stage: w.stage,
        recipient: w.recipient,
        totalAmount: fmtToken(totalAmountMinor),
        totalFee: fmtNative(totalFeeMinor),
        transfersCount: transfers.length,
        completedCount,
        failedCount,
        isConsolidated,
        finishedAt: w.finishedAt ? w.finishedAt.toISOString() : null,
        createdAt: w.createdAt.toISOString(),
        transfers,
      }
    })

    return {
      items,
      meta: createOffsetPaginationMeta({
        itemCount: items.length,
        totalItems: countRow?.count ?? 0,
        page: query.page,
        limit: query.limit,
      }),
    }
  }
}
