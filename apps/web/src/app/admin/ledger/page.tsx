"use client"

import { useCurrency } from "@/components/currency-context"
import { TokenIcon } from "@/components/token-asset-badge"
import { type AdminLedgerAccountItem, type AdminLedgerTransactionItem, webApi } from "@/lib/api"
import { truncateMiddle } from "@/lib/format"
import { Blockchain, BlockchainFormat, OrderValue, Token } from "@share"
import { LedgerAccountKind, LedgerTxType } from "@share/entities"
import { Suspense, useState } from "react"
import { z } from "zod"
import {
  createDataTable,
  DataTableClearFiltersButton,
  DataTableColumns,
  DataTableFilterSelect,
  DataTableSearchInput,
} from "../ui/data-table"
import { AdminPageHeader } from "../ui/shell/admin-page-header"

const accountsFilterSchema = z.object({
  search: z.string().optional(),
  kind: z.enum(LedgerAccountKind).optional(),
  blockchain: z.enum(Blockchain).optional(),
  token: z.enum(Token).optional(),
})
type AccountsFilter = z.output<typeof accountsFilterSchema>
type AccountsSort = "updatedAt" | "balanceMinor" | "code"

function LedgerBalanceCell({ item }: { item: AdminLedgerAccountItem }) {
  const { currency, formatFiat } = useCurrency()
  const isNegative = item.balance.startsWith("-")
  const fiatStr = formatFiat(item.balance, item.token as Token, currency)

  return (
    <div className="flex flex-col">
      <span className={`font-mono text-xs font-semibold ${isNegative ? "text-muted-foreground" : "text-success"}`}>
        {item.balance} {item.token}
      </span>
      <span className="text-muted-foreground font-mono text-[11px]">{fiatStr}</span>
    </div>
  )
}

const AccountsTable = createDataTable<AdminLedgerAccountItem, AccountsFilter, AccountsSort>({
  queryKey: "admin-ledger-accounts",
  filterSchema: accountsFilterSchema,
  sortableFields: ["updatedAt", "balanceMinor", "code"],
  defaultSort: { field: "updatedAt", order: OrderValue.DESC },
  fetcher: ({ page, limit, filter, sort }) => webApi.listLedgerAccounts({ page, limit, filter, sort }),
  createdAtColumn: { accessorKey: "updatedAt", label: "Updated" },
  columns: ({ createSortableHeader }) => [
    {
      accessorKey: "code",
      header: createSortableHeader("code", "Account Code"),
      cell: (info) => <span className="text-foreground font-mono text-xs font-medium">{String(info.getValue())}</span>,
    },
    DataTableColumns.createBadgeColumn<AdminLedgerAccountItem, string>({
      accessorKey: "kind",
      label: "Kind",
      variant: (kind) => (kind === LedgerAccountKind.WalletDeposit ? "success" : "info"),
    }),
    {
      id: "asset",
      header: "Asset",
      cell: (info) => (
        <div className="flex items-center gap-2">
          <TokenIcon token={info.row.original.token as Token} size={24} />
          <span className="text-foreground text-xs">
            {info.row.original.token} ·{" "}
            <span className="text-muted-foreground">
              {BlockchainFormat[info.row.original.blockchain as Blockchain] ?? info.row.original.blockchain}
            </span>
          </span>
        </div>
      ),
    },
    {
      accessorKey: "balanceMinor",
      header: createSortableHeader("balanceMinor", "Balance"),
      cell: (info) => <LedgerBalanceCell item={info.row.original} />,
    },
    {
      accessorKey: "version",
      header: "Ver",
      size: 70,
      cell: (info) => <span className="text-muted-foreground font-mono text-xs">v{String(info.getValue())}</span>,
    },
  ],
})

const txFilterSchema = z.object({
  search: z.string().optional(),
  type: z.enum(LedgerTxType).optional(),
})
type TxFilter = z.output<typeof txFilterSchema>
type TxSort = "createdAt"

const JournalTransactionsTable = createDataTable<AdminLedgerTransactionItem, TxFilter, TxSort>({
  queryKey: "admin-ledger-transactions",
  filterSchema: txFilterSchema,
  sortableFields: ["createdAt"],
  defaultSort: { field: "createdAt", order: OrderValue.DESC },
  fetcher: ({ page, limit, filter, sort }) => webApi.listLedgerTransactions({ page, limit, filter, sort }),
  columns: () => [
    DataTableColumns.createBadgeColumn<AdminLedgerTransactionItem, string>({
      accessorKey: "type",
      label: "Type",
      variant: (type) => (type === LedgerTxType.DepositReorg ? "destructive" : "info"),
    }),
    {
      accessorKey: "idempotencyKey",
      header: "Idempotency Key",
      cell: (info) => (
        <span className="text-foreground font-mono text-xs">{truncateMiddle(String(info.getValue()), 18, 10)}</span>
      ),
    },
    {
      id: "reference",
      header: "Reference",
      cell: (info) => {
        const { referenceType, referenceId } = info.row.original
        if (!referenceType) return <span className="text-muted-foreground">—</span>
        return (
          <span className="text-muted-foreground font-mono text-xs">
            {referenceType}:{referenceId ? truncateMiddle(referenceId, 8, 4) : ""}
          </span>
        )
      },
    },
    {
      accessorKey: "reversesTxId",
      header: "Reverses",
      cell: (info) => {
        const val = info.getValue() as string | null
        return val ? (
          <span className="text-destructive font-mono text-xs">{truncateMiddle(val, 8, 4)}</span>
        ) : (
          <span className="text-muted-foreground">—</span>
        )
      },
    },
  ],
})

const KIND_OPTIONS = Object.values(LedgerAccountKind).map((v) => ({ value: v, label: v }))
const BLOCKCHAIN_OPTIONS = Object.values(Blockchain).map((v) => ({ value: v, label: BlockchainFormat[v] ?? v }))
const TOKEN_OPTIONS = Object.values(Token).map((v) => ({ value: v, label: v }))
const TX_TYPE_OPTIONS = Object.values(LedgerTxType).map((v) => ({ value: v, label: v }))

function AccountsTableContent() {
  const { filter, setFilter, resetFilter, hasActiveFilters } = AccountsTable.useDataTableContext()
  return (
    <>
      <AccountsTable.Toolbar>
        <DataTableSearchInput
          value={filter.search}
          onChange={(search) => setFilter({ search })}
          placeholder="Search account code..."
          ariaLabel="Search ledger accounts"
        />
        <DataTableFilterSelect
          label="Kinds"
          value={filter.kind}
          options={KIND_OPTIONS}
          onChange={(kind) => setFilter({ kind: kind as LedgerAccountKind | undefined })}
        />
        <DataTableFilterSelect
          label="Blockchains"
          value={filter.blockchain}
          options={BLOCKCHAIN_OPTIONS}
          onChange={(blockchain) => setFilter({ blockchain: blockchain as Blockchain | undefined })}
        />
        <DataTableFilterSelect
          label="Tokens"
          value={filter.token}
          options={TOKEN_OPTIONS}
          onChange={(token) => setFilter({ token: token as Token | undefined })}
        />
        <DataTableClearFiltersButton visible={hasActiveFilters} onReset={resetFilter} />
      </AccountsTable.Toolbar>
      <AccountsTable.Table emptyLabel="No ledger accounts recorded yet." />
      <AccountsTable.Footer />
    </>
  )
}

function JournalTransactionsContent() {
  const { filter, setFilter, resetFilter, hasActiveFilters } = JournalTransactionsTable.useDataTableContext()
  return (
    <>
      <JournalTransactionsTable.Toolbar>
        <DataTableSearchInput
          value={filter.search}
          onChange={(search) => setFilter({ search })}
          placeholder="Search idempotency key or reference..."
          ariaLabel="Search journal transactions"
        />
        <DataTableFilterSelect
          label="Types"
          value={filter.type}
          options={TX_TYPE_OPTIONS}
          onChange={(type) => setFilter({ type: type as LedgerTxType | undefined })}
        />
        <DataTableClearFiltersButton visible={hasActiveFilters} onReset={resetFilter} />
      </JournalTransactionsTable.Toolbar>
      <JournalTransactionsTable.Table emptyLabel="No journal transactions recorded yet." />
      <JournalTransactionsTable.Footer />
    </>
  )
}

export default function AdminLedgerPage() {
  const [view, setView] = useState<"accounts" | "transactions">("accounts")

  return (
    <div>
      <AdminPageHeader
        title="Double-Entry Ledger"
        description="Append-only minor-unit accounts and zero-sum journal transactions."
        actions={
          <div className="border-border bg-muted inline-flex rounded-xl border p-1">
            <button
              type="button"
              onClick={() => setView("accounts")}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                view === "accounts"
                  ? "bg-card text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              Accounts
            </button>
            <button
              type="button"
              onClick={() => setView("transactions")}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                view === "transactions"
                  ? "bg-card text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              Journal Transactions
            </button>
          </div>
        }
      />

      <Suspense fallback={null}>
        {view === "accounts" ? (
          <AccountsTable.Provider>
            <AccountsTableContent />
          </AccountsTable.Provider>
        ) : (
          <JournalTransactionsTable.Provider>
            <JournalTransactionsContent />
          </JournalTransactionsTable.Provider>
        )}
      </Suspense>
    </div>
  )
}
