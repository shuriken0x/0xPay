"use client"

import { Loader2, Plus, RefreshCw, Search, X } from "lucide-react"
import Link from "next/link"
import { type ReactNode, useEffect, useState } from "react"
import type { DataTableContextValue } from "./data-table.types"

export function DataTableToolbar({ children, actions }: { children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-1 flex-wrap items-center gap-2.5">{children}</div>
      {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
    </div>
  )
}

export function DataTableStatusIndicator<TData, TFilter extends object, TSort extends string>({
  useDataTableContext,
}: {
  useDataTableContext: () => DataTableContextValue<TData, TFilter, TSort>
}) {
  const { isValidating, mutate } = useDataTableContext()
  return (
    <button
      type="button"
      onClick={() => void mutate()}
      aria-label="Refresh table"
      title="Refresh"
      className="border-border bg-card text-foreground hover:bg-muted inline-flex h-9 items-center gap-1.5 rounded-xl border px-3 text-xs font-medium transition"
    >
      {isValidating ? (
        <Loader2 className="text-primary h-3.5 w-3.5 animate-spin" />
      ) : (
        <RefreshCw className="h-3.5 w-3.5" />
      )}
      Refresh
    </button>
  )
}

export function DataTableCreateButton({ href, label = "Create" }: { href?: string; label?: string }) {
  if (!href) return null
  return (
    <Link
      href={href}
      className="bg-primary text-primary-foreground hover:bg-primary-hover inline-flex h-9 items-center gap-1.5 rounded-xl px-3.5 text-xs font-medium transition"
    >
      <Plus className="h-4 w-4" />
      {label}
    </Link>
  )
}

export function DataTableSearchInput({
  value,
  onChange,
  placeholder = "Search...",
  ariaLabel = "Search table",
}: {
  value: string | undefined
  onChange: (next: string | undefined) => void
  placeholder?: string
  ariaLabel?: string
}) {
  const [draft, setDraft] = useState(value ?? "")

  useEffect(() => {
    setDraft(value ?? "")
  }, [value])

  useEffect(() => {
    const trimmed = draft.trim()
    const current = (value ?? "").trim()
    if (trimmed === current) return
    const timer = window.setTimeout(() => {
      onChange(trimmed || undefined)
    }, 300)
    return () => window.clearTimeout(timer)
  }, [draft, value, onChange])

  return (
    <div className="relative min-w-[220px] flex-1 sm:max-w-xs">
      <Search className="text-muted-foreground pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2" />
      <input
        type="search"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        placeholder={placeholder}
        aria-label={ariaLabel}
        className="border-border bg-card text-foreground placeholder:text-muted-foreground focus:border-primary h-9 w-full rounded-xl border pl-9 pr-8 text-xs outline-none"
      />
      {draft ? (
        <button
          type="button"
          aria-label="Clear search"
          onClick={() => {
            setDraft("")
            onChange(undefined)
          }}
          className="text-muted-foreground hover:text-foreground absolute right-2.5 top-1/2 -translate-y-1/2"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      ) : null}
    </div>
  )
}

export function DataTableFilterSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: string | undefined
  options: ReadonlyArray<{ value: string; label: string }>
  onChange: (next: string | undefined) => void
}) {
  return (
    <select
      aria-label={label}
      value={value ?? ""}
      onChange={(event) => onChange(event.target.value || undefined)}
      className="border-border bg-card text-foreground focus:border-primary h-9 rounded-xl border px-3 text-xs outline-none"
    >
      <option value="">All {label}</option>
      {options.map((opt) => (
        <option key={opt.value} value={opt.value}>
          {opt.label}
        </option>
      ))}
    </select>
  )
}

export function DataTableClearFiltersButton({ visible, onReset }: { visible: boolean; onReset: () => void }) {
  if (!visible) return null
  return (
    <button
      type="button"
      onClick={onReset}
      className="border-border bg-muted text-foreground hover:bg-muted/80 inline-flex h-9 items-center gap-1 rounded-xl border px-3 text-xs font-medium"
    >
      <X className="h-3.5 w-3.5" />
      Reset filters
    </button>
  )
}
