"use client"

import { OrderValue } from "@share"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { type ColumnDef, getCoreRowModel, type SortingState, useReactTable } from "@tanstack/react-table"
import ms from "ms"
import { type Context, type ReactNode, useMemo, useState } from "react"
import type { DataTableContextValue, DataTableFetcher, DataTableUrlStateOptions } from "./data-table.types"
import { useDataTableUrlState } from "./use-data-table-url-state"

interface DataTableProviderProps<
  TData extends object,
  TFilter extends object,
  TSort extends string,
> extends DataTableUrlStateOptions<TFilter, TSort> {
  context: Context<DataTableContextValue<TData, TFilter, TSort> | null>
  queryKey: string
  columns: ColumnDef<TData, unknown>[]
  fetcher: DataTableFetcher<TData, TFilter, TSort>
  refreshIntervalMs?: number
  children: ReactNode
}

export function DataTableProvider<TData extends object, TFilter extends object, TSort extends string>({
  context,
  queryKey,
  columns,
  fetcher,
  refreshIntervalMs = ms("30s"),
  children,
  ...urlStateOptions
}: DataTableProviderProps<TData, TFilter, TSort>) {
  const urlState = useDataTableUrlState(urlStateOptions)
  const { page, limit, filter, sort } = urlState
  const [state, setState] = useState<Record<string, unknown>>({})

  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ["data-table", queryKey, page, limit, filter, sort],
    queryFn: () =>
      fetcher({
        page,
        limit,
        filter,
        sort: { [sort.field]: sort.order } as Partial<Record<TSort, OrderValue>>,
      }),
    placeholderData: keepPreviousData,
    refetchInterval: refreshIntervalMs,
  })

  const sorting: SortingState = useMemo(() => [{ id: sort.field, desc: sort.order === OrderValue.DESC }], [sort])

  const table = useReactTable({
    columns,
    data: data?.items ?? [],
    state: { sorting },
    getCoreRowModel: getCoreRowModel(),
    manualPagination: true,
    manualFiltering: true,
    manualSorting: true,
    enableMultiSort: false,
  })

  const value: DataTableContextValue<TData, TFilter, TSort> = {
    ...urlState,
    table,
    meta: data?.meta,
    isLoading,
    isValidating: isFetching,
    isError: Boolean(error),
    error,
    mutate: refetch,
    state,
    setState,
  }

  const Provider = context.Provider
  return <Provider value={value}>{children}</Provider>
}
