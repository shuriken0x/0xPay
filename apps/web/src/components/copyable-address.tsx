"use client"

import { truncateMiddle } from "@/lib/format"
import { Check, Copy } from "lucide-react"
import { useState } from "react"

export interface CopyableAddressProps {
  value: string | null | undefined
  prefix?: string
  head?: number
  tail?: number
  truncate?: boolean
  label?: string
  className?: string
}

/**
 * Click-to-copy monospace button for blockchain addresses,
 * transaction hashes, memos, and vault recipients.
 */
export function CopyableAddress({
  value,
  prefix,
  head = 10,
  tail = 6,
  truncate = true,
  label = "address",
  className = "",
}: CopyableAddressProps) {
  const [copied, setCopied] = useState(false)

  if (!value) {
    return <span className="text-muted-foreground">—</span>
  }

  const display = truncate ? truncateMiddle(value, head, tail) : value

  const handleCopy = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault()
    event.stopPropagation()
    void navigator.clipboard?.writeText(value)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1500)
  }

  return (
    <button
      type="button"
      onClick={handleCopy}
      title={copied ? "Copied!" : `Click to copy ${label}: ${value}`}
      className={`text-foreground hover:bg-muted group inline-flex max-w-full items-center gap-1.5 rounded-lg px-1.5 py-0.5 text-left font-mono text-xs transition-colors ${className}`.trim()}
    >
      {prefix ? <strong className="text-primary uppercase dark:text-blue-300">{prefix}</strong> : null}
      <span className="truncate">{display}</span>
      <span className="sr-only">Copy {label}</span>
      {copied ? (
        <Check className="text-success h-3.5 w-3.5 shrink-0" />
      ) : (
        <Copy className="text-muted-foreground group-hover:text-foreground h-3.5 w-3.5 shrink-0" />
      )}
    </button>
  )
}
