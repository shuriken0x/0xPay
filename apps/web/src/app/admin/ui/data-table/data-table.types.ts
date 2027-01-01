import { OrderValue, type OffsetPaginationMeta, type PaginatedResponse } from "@share"
import type { Table as TanstackTable } from "@tanstack/react-table"
import type { Dispatch, SetStateAction } from "react"
import type { ZodType } from "zod"

export const DEFAULT_LIMIT_OPTIONS = [10, 20, 50, 100] as const

export interface DataTableSort<TSort extends string> {
  field: TSort
  order: OrderValue
}

export interface DataTableListParams<TFilter extends object, TSort extends string> {
  page: number
  limit: number
  filter: TFilter
  sort: Partial<Record<TSort, OrderValue>>
}

export type DataTableFetcher<TData, TFilter extends object, TSort extends string> = (
  params: DataTableListParams<TFilter, TSort>,
) => Promise<PaginatedResponse<TData>>

export interface DataTableRoutesConfig<TData> {
  create?: string
  update?: (row: TData) => string
}

export interface DataTableUrlStateOptions<TFilter extends object, TSort extends string> {
  filterSchema: ZodType<TFilter>
  defaultFilter?: Partial<TFilter>
  persistentFilter?: Partial<TFilter>
  sortableFields: readonly TSort[]
  defaultSort: DataTableSort<TSort>
  limitOptions?: readonly number[]
  defaultLimit?: number
}

export interface DataTableUrlState<TFilter extends object, TSort extends string> {
  page: number
  limit: number
  setPage: (page: number) => void
  setLimit: (limit: number) => void
  filter: TFilter
  setFilter: (patch: Partial<TFilter>) => void
  resetFilter: () => void
  hasActiveFilters: boolean
  sort: DataTableSort<TSort>
  setSort: (field: TSort) => void
}

export interface DataTableContextValue<TData, TFilter extends object, TSort extends string> extends DataTableUrlState<
  TFilter,
  TSort
> {
  table: TanstackTable<TData>
  meta: OffsetPaginationMeta | undefined
  isLoading: boolean
  isValidating: boolean
  isError: boolean
  error: unknown
  mutate: () => Promise<unknown>
  state: Record<string, unknown>
  setState: Dispatch<SetStateAction<Record<string, unknown>>>
}
