"use client"

import { flexRender } from "@tanstack/react-table"
import { AlertTriangle, SearchX } from "lucide-react"
import type { DataTableContextValue } from "./data-table.types"
import { useDelayedFlag } from "./use-delayed-flag"

const LOADING_INDICATOR_DELAY_MS = 150
const ESTIMATED_ROW_HEIGHT_PX = 56

export interface DataTableTableProps<TData, TFilter extends object, TSort extends string> {
  useDataTableContext: () => DataTableContextValue<TData, TFilter, TSort>
  emptyLabel?: string
  errorLabel?: string
  className?: string
}

export function DataTableTable<TData, TFilter extends object, TSort extends string>({
  useDataTableContext,
  emptyLabel = "No entries to show",
  errorLabel = "Failed to load entries",
  className = "",
}: DataTableTableProps<TData, TFilter, TSort>) {
  const { table, isLoading, isError, limit, mutate } = useDataTableContext()
  const rows = table.getRowModel().rows
  const hasData = rows.length > 0

  const showFullLoader = isLoading && !hasData
  const showFullError = isError && !hasData
  const showSkeleton = useDelayedFlag(showFullLoader, LOADING_INDICATOR_DELAY_MS)
  const columnCount = table.getHeaderGroups()[0]?.headers.length ?? 1
  const skeletonRows = Math.min(limit, 8)

  return (
    <div className={`border-border bg-card shadow-xs overflow-x-auto rounded-2xl border ${className}`}>
      <table className="w-full border-collapse text-left text-sm">
        <thead>
          {table.getHeaderGroups().map((headerGroup) => (
            <tr key={headerGroup.id} className="border-border bg-muted/60 border-b">
              {headerGroup.headers.map((header) => (
                <th
                  key={header.id}
                  style={
                    header.column.columnDef.size !== undefined ? { width: header.column.columnDef.size } : undefined
                  }
                  className="text-muted-foreground whitespace-nowrap px-4 py-3 text-[11px] font-semibold uppercase tracking-wider"
                >
                  {header.isPlaceholder ? null : flexRender(header.column.columnDef.header, header.getContext())}
                </th>
              ))}
            </tr>
          ))}
        </thead>

        <tbody className="divide-border divide-y">
          {showFullLoader ? (
            showSkeleton ? (
              Array.from({ length: skeletonRows }).map((_, rowIdx) => (
                <tr key={`skeleton-${rowIdx}`}>
                  {Array.from({ length: columnCount }).map((__, colIdx) => (
                    <td key={`skeleton-${rowIdx}-${colIdx}`} className="px-4 py-3.5">
                      <div className="bg-muted h-4 w-24 animate-pulse rounded" />
                    </td>
                  ))}
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={columnCount}>
                  <div style={{ minHeight: Math.min(limit, 6) * ESTIMATED_ROW_HEIGHT_PX }} />
                </td>
              </tr>
            )
          ) : showFullError ? (
            <tr>
              <td colSpan={columnCount}>
                <div className="flex flex-col items-center justify-center gap-2 py-10 text-center">
                  <AlertTriangle className="text-destructive h-7 w-7" />
                  <p className="text-foreground text-sm font-medium">{errorLabel}</p>
                  <button
                    type="button"
                    onClick={() => void mutate()}
                    className="border-border bg-muted text-foreground hover:bg-muted/80 rounded-lg border px-3 py-1.5 text-xs font-medium"
                  >
                    Try again
                  </button>
                </div>
              </td>
            </tr>
          ) : !hasData ? (
            <tr>
              <td colSpan={columnCount}>
                <div className="flex flex-col items-center justify-center gap-2 py-10 text-center">
                  <SearchX className="text-muted-foreground h-7 w-7" />
                  <p className="text-muted-foreground text-sm">{emptyLabel}</p>
                </div>
              </td>
            </tr>
          ) : (
            rows.map((row) => (
              <tr key={row.id} className="hover:bg-muted/40 transition-colors">
                {row.getVisibleCells().map((cell) => (
                  <td
                    key={cell.id}
                    style={cell.column.columnDef.size !== undefined ? { width: cell.column.columnDef.size } : undefined}
                    className="text-foreground px-4 py-3.5"
                  >
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  )
}
