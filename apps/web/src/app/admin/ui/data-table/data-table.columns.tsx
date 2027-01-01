"use client"

import { OrderValue } from "@share"
import type { ColumnDef } from "@tanstack/react-table"
import { format, formatDistanceToNow } from "date-fns"
import { ArrowDown, ArrowUp, Check, ChevronsUpDown, Copy } from "lucide-react"
import Link from "next/link"
import { type JSX, useState } from "react"
import type { DataTableContextValue } from "./data-table.types"

export type BadgeVariant = "default" | "success" | "warning" | "destructive" | "info"

const BADGE_CLASSES: Record<BadgeVariant, string> = {
  default: "border-border bg-muted text-foreground",
  success:
    "border-emerald-600/20 bg-emerald-500/10 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300",
  warning:
    "border-amber-600/20 bg-amber-500/10 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-300",
  destructive:
    "border-rose-600/20 bg-rose-500/10 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-300",
  info: "border-primary/25 bg-primary/10 text-primary dark:border-primary/40 dark:bg-primary/15 dark:text-blue-300",
}

const DOT_CLASSES: Record<BadgeVariant, string> = {
  default: "bg-muted-foreground",
  success: "bg-emerald-600 dark:bg-emerald-400",
  warning: "bg-amber-600 dark:bg-amber-400",
  destructive: "bg-rose-600 dark:bg-rose-400",
  info: "bg-primary dark:bg-blue-400",
}

const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const UUID_V7_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const BIGINT_REGEX = /^\d+$/

function detectIdType(value: string): string {
  if (UUID_V7_REGEX.test(value)) return "UUIDv7"
  if (UUID_V4_REGEX.test(value)) return "UUIDv4"
  if (BIGINT_REGEX.test(value)) return "BigInt"
  return "ID"
}

function IdCell({ value, truncate, href }: { value: string; truncate: number; href?: string }) {
  const [copied, setCopied] = useState(false)
  const shortValue = value.length > truncate ? `${value.slice(0, truncate)}…` : value
  const idType = detectIdType(value)

  const handleCopy = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault()
    event.stopPropagation()
    void navigator.clipboard?.writeText(value)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1500)
  }

  const labelEl = (
    <span
      className={`text-foreground whitespace-nowrap font-mono text-xs ${href ? "hover:text-primary hover:underline" : ""}`}
    >
      {shortValue}
    </span>
  )

  return (
    <div className="group/id flex flex-col gap-0.5">
      <div className="flex items-center gap-1.5">
        {href ? <Link href={href}>{labelEl}</Link> : labelEl}
        <button
          type="button"
          onClick={handleCopy}
          aria-label="Copy ID"
          title="Copy ID"
          className="text-muted-foreground hover:bg-muted hover:text-foreground inline-flex h-5 w-5 shrink-0 items-center justify-center rounded transition"
        >
          {copied ? <Check className="text-success h-3 w-3" /> : <Copy className="h-3 w-3" />}
        </button>
      </div>
      <span className="text-muted-foreground whitespace-nowrap text-[11px]">{idType}</span>
    </div>
  )
}

export class DataTableColumns {
  static createSortableHeader<TData extends object, TFilter extends object, TSort extends string>(
    useDataTableContext: () => DataTableContextValue<TData, TFilter, TSort>,
    field: TSort,
    label: string,
  ) {
    return function SortableHeader(): JSX.Element {
      const { sort, setSort } = useDataTableContext()
      const isActive = sort.field === field
      const Icon = !isActive ? ChevronsUpDown : sort.order === OrderValue.ASC ? ArrowUp : ArrowDown

      return (
        <button
          type="button"
          onClick={() => setSort(field)}
          className={`inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider ${
            isActive ? "text-foreground" : "text-muted-foreground hover:text-foreground"
          }`}
        >
          {label}
          <Icon className={`h-3.5 w-3.5 ${!isActive ? "opacity-60" : ""}`} />
        </button>
      )
    }
  }

  static createIdColumn<TData extends object>(options: {
    accessorKey: keyof TData & string
    label?: string
    truncate?: number
    size?: number
    href?: (row: TData) => string
  }): ColumnDef<TData, unknown> {
    const { accessorKey, label = "ID", truncate = 12, size = 150, href } = options
    return {
      accessorKey,
      size,
      header: label,
      cell: (info) => {
        const value = String(info.getValue() ?? "")
        return <IdCell value={value} truncate={truncate} href={href ? href(info.row.original) : undefined} />
      },
    }
  }

  static createDateColumn<TData extends object>(options: {
    accessorKey: keyof TData & string
    label: string
    header?: string | (() => JSX.Element)
    dateFormat?: string
    size?: number
  }): ColumnDef<TData, unknown> {
    const { accessorKey, label, header, dateFormat = "dd.MM.yyyy HH:mm", size = 150 } = options
    return {
      accessorKey,
      size,
      header: header ?? label,
      cell: (info) => {
        const raw = info.getValue() as string | Date | null | undefined
        if (!raw) {
          return <span className="text-muted-foreground">—</span>
        }
        const date = new Date(raw)
        if (Number.isNaN(date.getTime())) {
          return <span className="text-muted-foreground">—</span>
        }
        return (
          <div className="flex flex-col gap-0.5">
            <span className="text-foreground whitespace-nowrap text-xs">
              {formatDistanceToNow(date, { addSuffix: true })}
            </span>
            <span className="text-muted-foreground whitespace-nowrap font-mono text-[11px]">
              {format(date, dateFormat)}
            </span>
          </div>
        )
      },
    }
  }

  static createBadgeColumn<TData extends object, TValue extends string>(options: {
    accessorKey: keyof TData & string
    label: string
    size?: number
    variant?: (value: TValue) => BadgeVariant
    displayLabel?: (value: TValue) => string
  }): ColumnDef<TData, unknown> {
    const { accessorKey, label, size = 120, variant, displayLabel } = options
    return {
      accessorKey,
      size,
      header: label,
      cell: (info) => {
        const value = info.getValue() as TValue
        const resolved = variant?.(value) ?? "default"
        const text = displayLabel?.(value) ?? value
        return (
          <span
            className={`inline-flex w-fit items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-medium capitalize ${BADGE_CLASSES[resolved]}`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${DOT_CLASSES[resolved]}`} />
            {text}
          </span>
        )
      },
    }
  }
}
