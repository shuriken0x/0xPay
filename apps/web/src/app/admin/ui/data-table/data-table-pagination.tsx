"use client"

import type { OffsetPaginationMeta } from "@share"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { DEFAULT_LIMIT_OPTIONS } from "./data-table.types"
import { getPaginationRange, getShowingEntriesLabel } from "./data-table.utils"

export interface DataTablePaginationProps {
  page: number
  meta: OffsetPaginationMeta | undefined
  setPage: (page: number) => void
  limit: number
  setLimit: (limit: number) => void
  limitOptions?: readonly number[]
}

export function DataTablePagination({
  page,
  meta,
  setPage,
  limit,
  setLimit,
  limitOptions = DEFAULT_LIMIT_OPTIONS,
}: DataTablePaginationProps) {
  if (!meta) {
    return <div className="h-10" aria-hidden />
  }

  const canGoPrev = page > 1
  const canGoNext = page < meta.totalPages

  return (
    <div className="mt-3 flex flex-col items-center justify-between gap-3 sm:flex-row">
      <div className="text-muted-foreground text-xs">{getShowingEntriesLabel(meta)}</div>

      {meta.totalPages > 1 ? (
        <nav className="flex items-center gap-1" aria-label="Pagination">
          <button
            type="button"
            disabled={!canGoPrev}
            onClick={() => setPage(page - 1)}
            aria-label="Previous page"
            className="border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground inline-flex h-8 w-8 items-center justify-center rounded-lg border transition disabled:pointer-events-none disabled:opacity-40"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>

          {getPaginationRange(page, meta.totalPages).map((item, idx) =>
            item === "ellipsis" ? (
              <span key={`ellipsis-${idx}`} className="text-muted-foreground px-2 text-xs">
                …
              </span>
            ) : (
              <button
                key={item}
                type="button"
                onClick={() => setPage(item)}
                aria-current={item === page ? "page" : undefined}
                className={`inline-flex h-8 min-w-8 items-center justify-center rounded-lg border px-2 text-xs font-medium transition ${
                  item === page
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-card text-foreground hover:bg-muted"
                }`}
              >
                {item}
              </button>
            ),
          )}

          <button
            type="button"
            disabled={!canGoNext}
            onClick={() => setPage(page + 1)}
            aria-label="Next page"
            className="border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground inline-flex h-8 w-8 items-center justify-center rounded-lg border transition disabled:pointer-events-none disabled:opacity-40"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </nav>
      ) : (
        <div />
      )}

      <div className="flex items-center gap-2">
        <label htmlFor="rows-per-page" className="text-muted-foreground text-xs">
          Rows
        </label>
        <select
          id="rows-per-page"
          value={limit}
          onChange={(event) => setLimit(Number(event.target.value))}
          className="border-border bg-card text-foreground focus:border-primary rounded-lg border px-2.5 py-1.5 text-xs outline-none"
        >
          {limitOptions.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      </div>
    </div>
  )
}
