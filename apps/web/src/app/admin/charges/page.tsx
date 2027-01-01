"use client"

import { CopyableAddress } from "@/components/copyable-address"
import { type AdminChargeItem, webApi } from "@/lib/api"
import { OrderValue } from "@share"
import { Suspense } from "react"
import { z } from "zod"
import { createDataTable, DataTableClearFiltersButton, DataTableSearchInput } from "../ui/data-table"
import { AdminPageHeader } from "../ui/shell/admin-page-header"

const chargesFilterSchema = z.object({
  search: z.string().optional(),
})

type ChargesFilter = z.output<typeof chargesFilterSchema>
type ChargesSort = "createdAt"

const ChargesTable = createDataTable<AdminChargeItem, ChargesFilter, ChargesSort>({
  queryKey: "admin-charges",
  filterSchema: chargesFilterSchema,
  sortableFields: ["createdAt"],
  defaultSort: { field: "createdAt", order: OrderValue.DESC },
  fetcher: ({ page, limit, filter, sort }) => webApi.listCharges({ page, limit, filter, sort }),
  columns: () => [
    {
      accessorKey: "reference",
      header: "Reference",
      cell: (info) => (
        <span className="text-foreground text-xs font-medium">{(info.getValue() as string | null) ?? "—"}</span>
      ),
    },
    {
      accessorKey: "memo",
      header: "Memo / Tag",
      cell: (info) => <CopyableAddress value={info.getValue() as string | null} truncate={false} label="memo tag" />,
    },
    {
      id: "wallets",
      header: "Permanent Wallets",
      cell: (info) => (
        <div className="flex flex-wrap gap-1.5">
          {info.row.original.wallets.map((w) => (
            <CopyableAddress
              key={`${w.blockchain}:${w.address ?? ""}`}
              value={w.address}
              prefix={w.blockchain}
              head={6}
              tail={4}
              label={`${w.blockchain} wallet address`}
              className="border-border bg-muted/60 border px-2 py-0.5 text-[11px]"
            />
          ))}
        </div>
      ),
    },
  ],
})

function ChargesTableContent() {
  const { filter, setFilter, resetFilter, hasActiveFilters } = ChargesTable.useDataTableContext()

  return (
    <>
      <ChargesTable.Toolbar>
        <DataTableSearchInput
          value={filter.search}
          onChange={(search) => setFilter({ search })}
          placeholder="Search charge ID, reference, or memo..."
          ariaLabel="Search charges"
        />
        <DataTableClearFiltersButton visible={hasActiveFilters} onReset={resetFilter} />
      </ChargesTable.Toolbar>
      <ChargesTable.Table emptyLabel="No permanent charges found." />
      <ChargesTable.Footer />
    </>
  )
}

export default function AdminChargesPage() {
  return (
    <div>
      <AdminPageHeader
        title="Charges"
        description="Permanent multi-chain receiving address sets allocated for recurring customer deposits."
      />
      <Suspense fallback={null}>
        <ChargesTable.Provider>
          <ChargesTableContent />
        </ChargesTable.Provider>
      </Suspense>
    </div>
  )
}
