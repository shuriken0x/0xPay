import type { Blockchain, FiatCurrency, OrderValue, PaginatedResponse, PricesData, Token } from "@share"
import type { UserSettingsData } from "@share/db/schema"
import type { WebhookType } from "@share/entities"
import type { InvoiceResponse, WebhookSettingsInput } from "@share/schemas"
import { AuthClient, type SessionTokensResult } from "./auth/auth-client"

export class HttpApiError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

interface RequestOptions extends RequestInit {
  /** Attaches Bearer JWT access token and transparently refreshes once on 401. */
  auth?: boolean
}

async function parseErrorDetail(response: Response): Promise<string> {
  let detail = `Request failed with HTTP ${response.status}`
  try {
    const errBody = (await response.json()) as { detail?: string; message?: string }
    detail = errBody.detail ?? errBody.message ?? detail
  } catch {
    // keep default
  }
  return detail
}

async function requestJson<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { auth = false, headers: rawHeaders, ...init } = options

  const sendWithToken = async (token: string | null) => {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(rawHeaders as Record<string, string> | undefined),
    }
    if (token) {
      headers.Authorization = `Bearer ${token}`
    }
    return fetch(path, {
      credentials: "include",
      headers,
      ...init,
    })
  }

  let usedToken: string | null = null
  if (auth) {
    usedToken = await AuthClient.getAccessToken()
  }

  let response = await sendWithToken(usedToken)

  if (auth && response.status === 401) {
    const refreshedToken = await AuthClient.refreshAccessToken(usedToken)
    response = await sendWithToken(refreshedToken)
    if (response.status === 401) {
      AuthClient.dropSessionIfTokenIs(refreshedToken)
    }
  }

  if (!response.ok) {
    throw new HttpApiError(response.status, await parseErrorDetail(response))
  }

  return (await response.json()) as T
}

function buildListQuery(params: {
  page: number
  limit: number
  filter?: Record<string, unknown>
  sort?: Partial<Record<string, OrderValue>>
}): string {
  const qs = new URLSearchParams()
  qs.set("page", String(params.page))
  qs.set("limit", String(params.limit))

  if (params.filter) {
    for (const [key, value] of Object.entries(params.filter)) {
      if (value !== undefined && value !== null && value !== "") {
        qs.set(key, String(value))
      }
    }
  }

  if (params.sort) {
    const first = Object.entries(params.sort)[0]
    if (first && first[1]) {
      qs.set("sortField", first[0])
      qs.set("sortOrder", first[1])
    }
  }

  return qs.toString()
}

export interface AdminOverview {
  currency: FiatCurrency
  totalBalanceFiat: string
  counts: {
    projects: number
    invoices: number
    charges: number
    deposits: number
    webhooks: number
    sweeps: number
  }
  dynamics: {
    inflow24hFiat: string
    balanceDeltaPercent24h: number
    dailyInflow7d: Array<{ day: string; fiat: string }>
    projects: {
      newLast7d: number
    }
    invoices: {
      last24h: number
      prev24h: number
      deltaPercent24h: number
      paidCount: number
      paidRatePercent: number
    }
    charges: {
      last24h: number
      activeWallets: number
    }
    deposits: {
      last24h: number
      prev24h: number
      deltaPercent24h: number
      confirmedCount: number
      pendingCount: number
    }
    webhooks: {
      last24h: number
      deliveredCount: number
      retryingCount: number
      deliveryRatePercent: number
    }
    treasury: {
      sweepsLast24h: number
      activeSweeps: number
      finishedSweeps: number
      activeFundings: number
    }
  }
  ledgerIntegrity: {
    ok: boolean
    unbalancedCount: number
    mismatchCount: number
    negativeCount: number
  }
  walletBalances: Array<{
    blockchain: Blockchain
    token: Token
    balance: string
    balanceMinor: string
    fiatValue: string
  }>
}

export interface AdminProjectItem {
  id: string
  name: string
  secretPreview: string
  secret?: string
  invoice: { tolerancePercent: number; minPriceInUsd: number }
  webhook: WebhookSettingsInput
  createdAt: string
}

export interface AdminInvoiceItem {
  id: string
  projectId: string | null
  blockchain: Blockchain
  token: Token
  address: string | null
  status: string
  fiatAmount: string
  fiatCurrency: FiatCurrency
  cryptoAmount: string
  confirmedCryptoAmount: string
  vsFiatRate: string
  paidPercent: number
  reference: string | null
  expiresAt: string
  createdAt: string
}

export interface AdminChargeItem {
  id: string
  projectId: string | null
  reference: string | null
  memo: string | null
  wallets: Array<{ blockchain: string; address: string | null }>
  createdAt: string
}

export interface AdminLedgerAccountItem {
  id: string
  code: string
  kind: string
  blockchain: string
  token: string
  balance: string
  balanceMinor: string
  allowNegative: boolean
  version: string
  updatedAt: string
  createdAt: string
}

export interface AdminLedgerTransactionItem {
  id: string
  idempotencyKey: string
  type: string
  reversesTxId: string | null
  referenceType: string | null
  referenceId: string | null
  createdAt: string
}

export interface AdminWebhookItem {
  id: string
  projectId: string
  type: string
  event: string
  status: string
  attempts: number
  lastError: string | null
  deliveredAt: string | null
  createdAt: string
}

export interface AdminDepositItem {
  id: string
  blockchain: Blockchain
  token: Token
  txid: string
  fromAddress: string | null
  toAddress: string
  amount: string
  amountMinor: string
  blockNumber: number | null
  status: string
  confirmedAt: string | null
  createdAt: string
}

export interface AdminWebhookDeliveryItem {
  id: string
  webhookId: string
  attempt: number
  httpStatus: number | null
  responseBody: string | null
  error: string | null
  durationMs: number
  createdAt: string
}

export interface AdminEnergyFundingTransferItem {
  id: string
  targetWalletId: string
  targetAddress: string | null
  amount: string
  estimatedFee: string
  actualFee: string | null
  status: string
  txid: string | null
  errorMessage: string | null
  finishedAt: string | null
  createdAt: string
}

export interface AdminEnergyFundingItem {
  id: string
  blockchain: string
  token: string
  nativeToken: string
  stage: string
  mainWalletId: string
  mainWalletAddress: string | null
  recipient: string
  targetAmount: string
  totalAmount: string
  totalFee: string
  transfersCount: number
  completedCount: number
  failedCount: number
  startWithdrawalProcess: boolean
  finishedAt: string | null
  createdAt: string
  transfers: AdminEnergyFundingTransferItem[]
}

export interface AdminConsolidatedWalletItem {
  walletId: string
  address: string | null
  amount: string
  estimatedFee: string
}

export interface AdminWithdrawalTransferItem {
  id: string
  walletId: string
  walletAddress: string | null
  amount: string
  estimatedFee: string
  actualFee: string | null
  status: string
  txid: string | null
  consolidationWallets: AdminConsolidatedWalletItem[]
  errorMessage: string | null
  finishedAt: string | null
  createdAt: string
}

export interface AdminWithdrawalItem {
  id: string
  fundingId: string | null
  blockchain: string
  token: string
  nativeToken: string
  stage: string
  recipient: string
  totalAmount: string
  totalFee: string
  transfersCount: number
  completedCount: number
  failedCount: number
  isConsolidated: boolean
  finishedAt: string | null
  createdAt: string
  transfers: AdminWithdrawalTransferItem[]
}

export interface AdminNetworkStatusItem {
  blockchain: Blockchain
  family: string
  enabled: boolean
  registered: boolean
  rpcConfigured: boolean
  rpcHeight: number | null
  lastIndexedHeight: number | null
  lag: number | null
  error: string | null
}

export interface TestWebhookResult {
  ok: boolean
  url: string
  httpStatus: number | null
  durationMs: number
  responseBody: string | null
  signature: string
  error: string | null
}

export interface TableListRequest {
  page: number
  limit: number
  filter?: Record<string, unknown>
  sort?: Partial<Record<string, OrderValue>>
}

export const webApi = {
  retrieveInvoice: (id: string) => requestJson<InvoiceResponse>(`/api/invoice/retrieve?id=${encodeURIComponent(id)}`),

  signIn: (email: string, password: string, rememberMe = true) =>
    requestJson<SessionTokensResult>("/api/auth/sign-in", {
      method: "POST",
      body: JSON.stringify({ email, password, rememberMe }),
    }),

  signOut: () => requestJson<{ ok: boolean }>("/api/auth/sign-out", { method: "POST" }),

  getCurrencyPrices: () =>
    requestJson<{ prices: PricesData; lastSyncedAt: string | null }>("/api/currency-converter/prices"),

  getOverview: (currency?: FiatCurrency) =>
    requestJson<AdminOverview>(
      currency ? `/api/admin/overview?currency=${encodeURIComponent(currency)}` : "/api/admin/overview",
      { auth: true },
    ),

  listProjects: (params: TableListRequest) =>
    requestJson<PaginatedResponse<AdminProjectItem>>(`/api/admin/projects?${buildListQuery(params)}`, { auth: true }),

  getProject: (id: string) =>
    requestJson<AdminProjectItem>(`/api/admin/projects/${encodeURIComponent(id)}`, { auth: true }),

  createProject: (input: { name: string; tolerancePercent?: number; minPriceInUsd?: number }) =>
    requestJson<AdminProjectItem>("/api/admin/projects", {
      method: "POST",
      auth: true,
      body: JSON.stringify(input),
    }),

  updateProject: (
    id: string,
    input: {
      name?: string
      tolerancePercent?: number
      minPriceInUsd?: number
      webhook?: WebhookSettingsInput
      rotateSecret?: boolean
    },
  ) =>
    requestJson<AdminProjectItem>(`/api/admin/projects/${encodeURIComponent(id)}`, {
      method: "PATCH",
      auth: true,
      body: JSON.stringify(input),
    }),

  listInvoices: (params: TableListRequest) =>
    requestJson<PaginatedResponse<AdminInvoiceItem>>(`/api/admin/invoices?${buildListQuery(params)}`, { auth: true }),

  listCharges: (params: TableListRequest) =>
    requestJson<PaginatedResponse<AdminChargeItem>>(`/api/admin/charges?${buildListQuery(params)}`, { auth: true }),

  listLedgerAccounts: (params: TableListRequest) =>
    requestJson<PaginatedResponse<AdminLedgerAccountItem>>(`/api/admin/ledger/accounts?${buildListQuery(params)}`, {
      auth: true,
    }),

  listLedgerTransactions: (params: TableListRequest) =>
    requestJson<PaginatedResponse<AdminLedgerTransactionItem>>(
      `/api/admin/ledger/transactions?${buildListQuery(params)}`,
      { auth: true },
    ),

  listWebhooks: (params: TableListRequest) =>
    requestJson<PaginatedResponse<AdminWebhookItem>>(`/api/admin/webhooks?${buildListQuery(params)}`, { auth: true }),

  listDeposits: (params: TableListRequest) =>
    requestJson<PaginatedResponse<AdminDepositItem>>(`/api/admin/deposits?${buildListQuery(params)}`, { auth: true }),

  listWebhookDeliveries: (webhookId: string) =>
    requestJson<AdminWebhookDeliveryItem[]>(`/api/admin/webhooks/${encodeURIComponent(webhookId)}/deliveries`, {
      auth: true,
    }),

  replayWebhook: (webhookId: string) =>
    requestJson<{ webhookId: string; status: string }>(`/api/admin/webhooks/${encodeURIComponent(webhookId)}/replay`, {
      method: "POST",
      auth: true,
    }),

  testProjectWebhook: (projectId: string, type: WebhookType) =>
    requestJson<TestWebhookResult>(`/api/admin/projects/${encodeURIComponent(projectId)}/test-webhook`, {
      method: "POST",
      auth: true,
      body: JSON.stringify({ type }),
    }),

  getTreasurySettings: () => requestJson<UserSettingsData>("/api/admin/treasury/settings", { auth: true }),

  saveTreasurySettings: (data: UserSettingsData) =>
    requestJson<UserSettingsData>("/api/admin/treasury/settings", {
      method: "PUT",
      auth: true,
      body: JSON.stringify(data),
    }),

  runForwarding: () =>
    requestJson<Array<{ blockchain: Blockchain; token: Token; mode: string; walletCount: number; reason?: string }>>(
      "/api/admin/treasury/run-forwarding",
      { method: "POST", auth: true },
    ),

  listEnergyFundings: (params: TableListRequest) =>
    requestJson<PaginatedResponse<AdminEnergyFundingItem>>(
      `/api/admin/treasury/energy-fundings?${buildListQuery(params)}`,
      { auth: true },
    ),

  listWithdrawals: (params: TableListRequest) =>
    requestJson<PaginatedResponse<AdminWithdrawalItem>>(`/api/admin/treasury/withdrawals?${buildListQuery(params)}`, {
      auth: true,
    }),

  listNetworks: () => requestJson<AdminNetworkStatusItem[]>("/api/admin/networks", { auth: true }),

  rescanNetwork: (input: { blockchain: Blockchain; fromHeight: number; toHeight: number }) =>
    requestJson<{
      blockchain: Blockchain
      fromHeight: number
      toHeight: number
      depositsObserved: number
      depositsCreated: number
    }>("/api/admin/networks/rescan", { method: "POST", auth: true, body: JSON.stringify(input) }),
}
