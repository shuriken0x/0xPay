"use client"

import { createContext, useContext } from "react"
import type { DataTableContextValue } from "./data-table.types"

export function createDataTableContext<TData, TFilter extends object, TSort extends string>() {
  const DataTableContext = createContext<DataTableContextValue<TData, TFilter, TSort> | null>(null)

  function useDataTableContext(): DataTableContextValue<TData, TFilter, TSort> {
    const ctx = useContext(DataTableContext)
    if (!ctx) {
      throw new Error("useDataTableContext must be used inside DataTableProvider")
    }
    return ctx
  }

  return { DataTableContext, useDataTableContext }
}
