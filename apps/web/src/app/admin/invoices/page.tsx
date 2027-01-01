"use client"

import { CopyableAddress } from "@/components/copyable-address"
import { useCurrency } from "@/components/currency-context"
import { TokenIcon } from "@/components/token-asset-badge"
import { type AdminInvoiceItem, webApi } from "@/lib/api"
import { formatCryptoAmountUp } from "@/lib/format"
import { Blockchain, BlockchainFormat, OrderValue, Token } from "@share"
import { ChargeInvoiceStatus } from "@share/entities"
import { ExternalLink } from "lucide-react"
import Link from "next/link"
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

const invoicesFilterSchema = z.object({
  search: z.string().optional(),
  status: z.enum(ChargeInvoiceStatus).optional(),
  blockchain: z.enum(Blockchain).optional(),
  token: z.enum(Token).optional(),
})

type InvoicesFilter = z.output<typeof invoicesFilterSchema>
type InvoicesSort = "createdAt" | "expiresAt" | "fiatAmount"

function invoiceStatusVariant(status: string): BadgeVariant {
  switch (status) {
    case ChargeInvoiceStatus.Paid:
    case ChargeInvoiceStatus.OverPaid:
      return "success"
    case ChargeInvoiceStatus.UnderPaid:
      return "warning"
    case ChargeInvoiceStatus.Expired:
      return "destructive"
    default:
      return "info"
  }
}

function invoiceStatusLabel(status: string): string {
  switch (status) {
    case ChargeInvoiceStatus.UnderPaid:
      return "Paid partially"
    case ChargeInvoiceStatus.OverPaid:
      return "Overpaid"
    default:
      return status
  }
}

function InvoicePriceCell({ invoice }: { invoice: AdminInvoiceItem }) {
  const { currency, formatFiat } = useCurrency()
  const cleanCrypto = formatCryptoAmountUp(invoice.cryptoAmount)
  const fiatFormatted = formatFiat(invoice.fiatAmount, invoice.fiatCurrency, currency)

  return (
    <div className="flex items-center gap-3">
      <TokenIcon token={invoice.token} size={36} />
      <div className="flex flex-col gap-0.5">
        <div className="flex flex-wrap items-baseline gap-1.5 whitespace-nowrap">
          <span className="text-foreground font-mono text-sm font-semibold">
            {cleanCrypto} {invoice.token}
          </span>
          <span className="text-muted-foreground text-xs">≈ {fiatFormatted}</span>
        </div>
        <span className="text-muted-foreground whitespace-nowrap text-xs">
          {BlockchainFormat[invoice.blockchain] ?? invoice.blockchain}
        </span>
      </div>
    </div>
  )
}

function InvoicePaidCell({ invoice }: { invoice: AdminInvoiceItem }) {
  const { currency, formatFiat } = useCurrency()
  const requiredFormatted = formatFiat(invoice.fiatAmount, invoice.fiatCurrency, currency)
  const paidFiatFormatted = formatFiat(invoice.confirmedCryptoAmount, invoice.token, currency)
  const clampedPct = Math.max(0, Math.min(100, invoice.paidPercent))

  return (
    <div className="flex min-w-[140px] flex-col gap-1">
      <span className="text-foreground whitespace-nowrap font-mono text-xs">
        {paidFiatFormatted} <span className="text-muted-foreground">/ {requiredFormatted}</span>
      </span>
      <div className="flex items-center gap-2">
        <div className="bg-muted h-1.5 w-20 overflow-hidden rounded-full">
          <div className="bg-primary h-full rounded-full transition-all" style={{ width: `${clampedPct}%` }} />
        </div>
        <span className="text-muted-foreground font-mono text-[11px]">{invoice.paidPercent}%</span>
      </div>
    </div>
  )
}

const InvoicesTable = createDataTable<AdminInvoiceItem, InvoicesFilter, InvoicesSort>({
  queryKey: "admin-invoices",
  filterSchema: invoicesFilterSchema,
  sortableFields: ["createdAt", "expiresAt", "fiatAmount"],
  defaultSort: { field: "createdAt", order: OrderValue.DESC },
  fetcher: ({ page, limit, filter, sort }) => webApi.listInvoices({ page, limit, filter, sort }),
  columns: ({ createSortableHeader }) => [
    {
      accessorKey: "fiatAmount",
      header: createSortableHeader("fiatAmount", "Price"),
      cell: (info) => <InvoicePriceCell invoice={info.row.original} />,
    },
    {
      id: "paid",
      header: "Paid",
      cell: (info) => <InvoicePaidCell invoice={info.row.original} />,
    },
    DataTableColumns.createBadgeColumn<AdminInvoiceItem, string>({
      accessorKey: "status",
      label: "Status",
      variant: invoiceStatusVariant,
      displayLabel: invoiceStatusLabel,
    }),
    {
      accessorKey: "address",
      header: "Address",
      cell: (info) => <CopyableAddress value={info.row.original.address} label="deposit address" />,
    },
    {
      id: "checkout",
      header: "Checkout",
      size: 90,
      cell: (info) => (
        <Link
          href={`/invoice/${info.row.original.id}`}
          className="text-primary inline-flex items-center gap-1 text-xs font-medium hover:underline dark:text-blue-300"
        >
          Open
          <ExternalLink className="h-3 w-3" />
        </Link>
      ),
    },
  ],
})

const STATUS_OPTIONS = Object.values(ChargeInvoiceStatus).map((v) => ({ value: v, label: invoiceStatusLabel(v) }))
const BLOCKCHAIN_OPTIONS = Object.values(Blockchain).map((v) => ({ value: v, label: BlockchainFormat[v] ?? v }))
const TOKEN_OPTIONS = Object.values(Token).map((v) => ({ value: v, label: v }))

function InvoicesTableContent() {
  const { filter, setFilter, resetFilter, hasActiveFilters } = InvoicesTable.useDataTableContext()

  return (
    <>
      <InvoicesTable.Toolbar>
        <DataTableSearchInput
          value={filter.search}
          onChange={(search) => setFilter({ search })}
          placeholder="Search UUID, address, or reference..."
          ariaLabel="Search invoices"
        />
        <DataTableFilterSelect
          label="Statuses"
          value={filter.status}
          options={STATUS_OPTIONS}
          onChange={(status) => setFilter({ status: status as ChargeInvoiceStatus | undefined })}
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
      </InvoicesTable.Toolbar>
      <InvoicesTable.Table emptyLabel="No invoices match the current filter." />
      <InvoicesTable.Footer />
    </>
  )
}

export default function AdminInvoicesPage() {
  return (
    <div>
      <AdminPageHeader
        title="Invoices"
        description="Time-bound merchant invoices with token pricing, payment progress, click-to-copy addresses, and checkout links."
      />
      <Suspense fallback={null}>
        <InvoicesTable.Provider>
          <InvoicesTableContent />
        </InvoicesTable.Provider>
      </Suspense>
    </div>
  )
}
