"use client"

import { CopyableAddress } from "@/components/copyable-address"
import { useCurrency } from "@/components/currency-context"
import { TokenIcon } from "@/components/token-asset-badge"
import { type AdminDepositItem, webApi } from "@/lib/api"
import { formatCryptoAmountUp } from "@/lib/format"
import { Blockchain, BlockchainFormat, OrderValue, Token, TokenService } from "@share"
import { DepositStatus } from "@share/entities"
import { ExternalLink } from "lucide-react"
import { Suspense } from "react"
import { z } from "zod"
import {
  type BadgeVariant,
  createDataTable,
  DataTableClearFiltersButton,
  DataTableColumns,
  DataTableFilterSelect,
  DataTableSearchInput,
} from "../ui/data-table"
import { AdminPageHeader } from "../ui/shell/admin-page-header"

const transactionsFilterSchema = z.object({
  search: z.string().optional(),
  status: z.enum(DepositStatus).optional(),
  blockchain: z.enum(Blockchain).optional(),
  token: z.enum(Token).optional(),
})

type TransactionsFilter = z.output<typeof transactionsFilterSchema>
type TransactionsSort = "createdAt" | "blockNumber"

function txStatusVariant(status: string): BadgeVariant {
  if (status === DepositStatus.Confirmed) return "success"
  if (status === DepositStatus.Orphaned) return "destructive"
  return "warning"
}

function TransactionAmountCell({ item }: { item: AdminDepositItem }) {
  const { currency, formatFiat } = useCurrency()
  const cleanAmount = formatCryptoAmountUp(item.amount)
  const fiatFormatted = formatFiat(item.amount, item.token, currency)

  return (
    <div className="flex items-center gap-3">
      <TokenIcon token={item.token} size={32} />
      <div className="flex flex-col">
        <span className="text-foreground whitespace-nowrap font-mono text-sm font-semibold">
          +{cleanAmount} {item.token}
          <span className="text-muted-foreground ml-1.5 font-sans text-xs font-normal">≈ {fiatFormatted}</span>
        </span>
        <span className="text-muted-foreground text-xs">{BlockchainFormat[item.blockchain] ?? item.blockchain}</span>
      </div>
    </div>
  )
}

const TransactionsTable = createDataTable<AdminDepositItem, TransactionsFilter, TransactionsSort>({
  queryKey: "admin-transactions",
  filterSchema: transactionsFilterSchema,
  sortableFields: ["createdAt", "blockNumber"],
  defaultSort: { field: "createdAt", order: OrderValue.DESC },
  fetcher: ({ page, limit, filter, sort }) => webApi.listDeposits({ page, limit, filter, sort }),
  columns: ({ createSortableHeader }) => [
    {
      id: "amount",
      header: "Amount",
      cell: (info) => <TransactionAmountCell item={info.row.original} />,
    },
    DataTableColumns.createBadgeColumn<AdminDepositItem, string>({
      accessorKey: "status",
      label: "Status",
      variant: txStatusVariant,
    }),
    {
      accessorKey: "txid",
      header: "TXID",
      cell: (info) => {
        const txid = String(info.getValue())
        const url = TokenService.getExplorerTxUrl(txid, info.row.original.blockchain)
        return (
          <div className="flex items-center gap-1">
            <CopyableAddress value={txid} head={7} tail={4} label="transaction hash" />
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              title="View in block explorer"
              aria-label={`View transaction ${txid} in explorer`}
              className="text-primary hover:bg-muted inline-flex h-6 w-6 items-center justify-center rounded-md dark:text-blue-300"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>
        )
      },
    },
    {
      accessorKey: "toAddress",
      header: "To Address",
      cell: (info) => <CopyableAddress value={String(info.getValue())} head={7} tail={4} label="deposit address" />,
    },
    {
      accessorKey: "blockNumber",
      header: createSortableHeader("blockNumber", "Block"),
      size: 110,
      cell: (info) => {
        const num = info.getValue() as number | null
        return <span className="text-muted-foreground font-mono text-xs">{num !== null ? `#${num}` : "—"}</span>
      },
    },
  ],
})

const STATUS_OPTIONS = Object.values(DepositStatus).map((v) => ({ value: v, label: v }))
const BLOCKCHAIN_OPTIONS = Object.values(Blockchain).map((v) => ({ value: v, label: BlockchainFormat[v] ?? v }))
const TOKEN_OPTIONS = Object.values(Token).map((v) => ({ value: v, label: v }))

function TransactionsTableContent() {
  const { filter, setFilter, resetFilter, hasActiveFilters } = TransactionsTable.useDataTableContext()
  return (
    <>
      <TransactionsTable.Toolbar>
        <DataTableSearchInput
          value={filter.search}
          onChange={(search) => setFilter({ search })}
          placeholder="Search txid, address, or transaction ID..."
          ariaLabel="Search transactions"
        />
        <DataTableFilterSelect
          label="Statuses"
          value={filter.status}
          options={STATUS_OPTIONS}
          onChange={(status) => setFilter({ status: status as DepositStatus | undefined })}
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
      </TransactionsTable.Toolbar>
      <TransactionsTable.Table emptyLabel="No on-chain transactions indexed yet." />
      <TransactionsTable.Footer />
    </>
  )
}

export default function AdminTransactionsPage() {
  return (
    <div>
      <AdminPageHeader
        title="Transactions"
        description="Incoming on-chain transactions across watched invoice and charge wallets, including confirmations and reorg tracking."
      />
      <Suspense fallback={null}>
        <TransactionsTable.Provider>
          <TransactionsTableContent />
        </TransactionsTable.Provider>
      </Suspense>
    </div>
  )
}
