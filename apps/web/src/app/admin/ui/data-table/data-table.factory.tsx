"use client"

import type { ColumnDef } from "@tanstack/react-table"
import type { JSX, ReactNode } from "react"
import { DataTableCreateButton, DataTableStatusIndicator, DataTableToolbar } from "./data-table-controls"
import { DataTablePagination } from "./data-table-pagination"
import { DataTableTable } from "./data-table-table"
import { DataTableColumns } from "./data-table.columns"
import { createDataTableContext } from "./data-table.context"
import { DataTableProvider } from "./data-table.provider"
import type { DataTableFetcher, DataTableRoutesConfig, DataTableUrlStateOptions } from "./data-table.types"

export interface CreateDataTableColumnHelpers<TData extends object, TSort extends string> {
  createSortableHeader: (field: TSort, label: string) => () => JSX.Element
  routes?: DataTableRoutesConfig<TData>
}

export interface CreateDataTableConfig<
  TData extends object,
  TFilter extends object,
  TSort extends string,
> extends DataTableUrlStateOptions<TFilter, TSort> {
  queryKey: string
  fetcher: DataTableFetcher<TData, TFilter, TSort>
  refreshIntervalMs?: number
  columns: (helpers: CreateDataTableColumnHelpers<TData, TSort>) => ColumnDef<TData, unknown>[]
  routes?: DataTableRoutesConfig<TData>
  idColumn?: false | { accessorKey?: keyof TData & string; label?: string; truncate?: number; size?: number }
  createdAtColumn?: false | { accessorKey?: keyof TData & string; label?: string; dateFormat?: string; size?: number }
}

function hasColumnKey<TData extends object>(columns: ColumnDef<TData, unknown>[], key: string): boolean {
  return columns.some((col) => {
    const record = col as { accessorKey?: unknown; id?: unknown }
    return record.accessorKey === key || record.id === key
  })
}

export function createDataTable<TData extends object, TFilter extends object, TSort extends string>(
  config: CreateDataTableConfig<TData, TFilter, TSort>,
) {
  const { DataTableContext, useDataTableContext } = createDataTableContext<TData, TFilter, TSort>()
  const { columns: buildColumns, routes, idColumn, createdAtColumn, ...providerConfig } = config

  const createSortableHeader = (field: TSort, label: string) =>
    DataTableColumns.createSortableHeader(useDataTableContext, field, label)

  const rawColumns = buildColumns({ createSortableHeader, routes })
  const columns: ColumnDef<TData, unknown>[] = [...rawColumns]

  if (idColumn !== false) {
    const idKey = (idColumn?.accessorKey ?? "id") as keyof TData & string
    if (!hasColumnKey(rawColumns, idKey)) {
      columns.unshift(
        DataTableColumns.createIdColumn({
          accessorKey: idKey,
          label: idColumn?.label ?? "ID",
          truncate: idColumn?.truncate,
          size: idColumn?.size,
          href: routes?.update,
        }),
      )
    }
  }

  if (createdAtColumn !== false) {
    const createdKey = (createdAtColumn?.accessorKey ?? "createdAt") as keyof TData & string
    if (!hasColumnKey(rawColumns, createdKey)) {
      const createdLabel = createdAtColumn?.label ?? "Created"
      const sortableField = providerConfig.sortableFields.find((field) => field === (createdKey as string))
      const header = sortableField ? createSortableHeader(sortableField, createdLabel) : createdLabel

      columns.push(
        DataTableColumns.createDateColumn({
          accessorKey: createdKey,
          label: createdLabel,
          header,
          dateFormat: createdAtColumn?.dateFormat,
          size: createdAtColumn?.size,
        }),
      )
    }
  }

  function Provider({ children }: { children: ReactNode }) {
    return (
      <DataTableProvider context={DataTableContext} columns={columns} {...providerConfig}>
        {children}
      </DataTableProvider>
    )
  }

  function Table(
    props: Omit<React.ComponentProps<typeof DataTableTable<TData, TFilter, TSort>>, "useDataTableContext">,
  ) {
    return <DataTableTable {...props} useDataTableContext={useDataTableContext} />
  }

  function StatusIndicator() {
    return <DataTableStatusIndicator useDataTableContext={useDataTableContext} />
  }

  function Toolbar({
    children,
    actions,
    createLabel,
  }: {
    children?: ReactNode
    actions?: ReactNode
    createLabel?: string
  }) {
    return (
      <DataTableToolbar
        actions={
          <>
            <StatusIndicator />
            {actions}
            <DataTableCreateButton href={routes?.create} label={createLabel} />
          </>
        }
      >
        {children}
      </DataTableToolbar>
    )
  }

  function Footer() {
    const { page, meta, setPage, limit, setLimit } = useDataTableContext()
    return (
      <DataTablePagination
        page={page}
        meta={meta}
        setPage={setPage}
        limit={limit}
        setLimit={setLimit}
        limitOptions={providerConfig.limitOptions}
      />
    )
  }

  return { Provider, useDataTableContext, Table, StatusIndicator, Toolbar, Footer }
}
