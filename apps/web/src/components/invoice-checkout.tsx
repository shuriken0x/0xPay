"use client"

import { BrandLogo } from "@/components/brand-logo"
import { ThemeToggle } from "@/components/theme-context"
import { TokenIcon } from "@/components/token-asset-badge"
import { HttpApiError, webApi } from "@/lib/api"
import { formatCountdown, formatCryptoAmountUp, truncateMiddle } from "@/lib/format"
import { buildPaymentUri } from "@/lib/qr"
import { BlockchainFormat, TokenService } from "@share"
import { ChargeInvoiceStatus } from "@share/entities"
import { useQuery } from "@tanstack/react-query"
import { AlertCircle, Check, CheckCircle2, Clock, Copy, ExternalLink, Loader2, RefreshCw } from "lucide-react"
import Link from "next/link"
import { useEffect, useState } from "react"
import { QrCode } from "./qr-code"

const TERMINAL_STATUSES = new Set<string>([
  ChargeInvoiceStatus.Paid,
  ChargeInvoiceStatus.OverPaid,
  ChargeInvoiceStatus.Expired,
])

function statusStyle(status: string): string {
  switch (status) {
    case ChargeInvoiceStatus.Paid:
    case ChargeInvoiceStatus.OverPaid:
      return "border-emerald-600/20 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
    case ChargeInvoiceStatus.Expired:
      return "border-rose-600/20 bg-rose-500/10 text-rose-700 dark:text-rose-300"
    case ChargeInvoiceStatus.UnderPaid:
      return "border-amber-600/20 bg-amber-500/10 text-amber-800 dark:text-amber-300"
    default:
      return "border-primary/25 bg-primary/10 text-primary dark:text-blue-300"
  }
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false)

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      // Clipboard API unavailable in non-secure contexts
    }
  }

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      aria-label={`Copy ${label}`}
      className="border-border bg-card text-foreground hover:bg-muted inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition"
    >
      {copied ? <Check className="text-success h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
      {copied ? "Copied" : "Copy"}
    </button>
  )
}

export function InvoiceCheckout({ invoiceId }: { invoiceId: string }) {
  const [nowMs, setNowMs] = useState(() => Date.now())

  const { data, error, isLoading, isFetching, refetch } = useQuery({
    queryKey: ["invoice", invoiceId],
    queryFn: () => webApi.retrieveInvoice(invoiceId),
    refetchInterval: (query) => {
      const status = query.state.data?.status
      if (status && TERMINAL_STATUSES.has(status)) {
        return false
      }
      return 5000
    },
  })

  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowMs(Date.now())
    }, 1000)
    return () => window.clearInterval(timer)
  }, [])

  if (isLoading) {
    return (
      <div className="mx-auto flex min-h-screen max-w-lg items-center justify-center px-4">
        <div className="text-muted-foreground flex items-center gap-3">
          <Loader2 className="text-primary h-5 w-5 animate-spin" />
          <span>Loading invoice...</span>
        </div>
      </div>
    )
  }

  if (error || !data) {
    const message = error instanceof HttpApiError ? error.message : "Invoice could not be loaded."
    return (
      <div className="mx-auto flex min-h-screen max-w-lg flex-col items-center justify-center px-4 text-center">
        <AlertCircle className="text-destructive h-10 w-10" />
        <h1 className="text-foreground mt-4 text-xl font-semibold">Invoice unavailable</h1>
        <p className="text-muted-foreground mt-2 text-sm">{message}</p>
        <Link
          href="/"
          className="border-border bg-card text-foreground hover:bg-muted mt-6 rounded-xl border px-4 py-2 text-sm"
        >
          Back to 0xPay
        </Link>
      </div>
    )
  }

  const remainingMs = new Date(data.expiresAt).getTime() - nowMs
  const displayAmount = formatCryptoAmountUp(data.pricing.crypto.amount)
  const displayRemaining = formatCryptoAmountUp(data.totals.remaining)
  const displayConfirmed = formatCryptoAmountUp(data.totals.confirmed)
  const displayPending = formatCryptoAmountUp(data.totals.pending)
  const isPaid = data.status === ChargeInvoiceStatus.Paid || data.status === ChargeInvoiceStatus.OverPaid
  const isExpired = data.status === ChargeInvoiceStatus.Expired
  const chainName = BlockchainFormat[data.blockchain] ?? data.blockchain
  const paymentUri = buildPaymentUri({
    blockchain: data.blockchain,
    token: data.token,
    address: data.address,
    amount: displayAmount,
    memo: data.meta.memo,
  })

  return (
    <main className="mx-auto min-h-screen max-w-xl px-4 py-10">
      <div className="mb-6 flex items-center justify-between">
        <Link href="/" className="inline-flex items-center">
          <BrandLogo size={26} />
        </Link>
        <div className="flex items-center gap-2">
          <ThemeToggle />
          <button
            type="button"
            onClick={() => void refetch()}
            className="border-border bg-card text-foreground hover:bg-muted inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "text-primary animate-spin" : ""}`} />
            Refresh
          </button>
        </div>
      </div>

      <section className="border-border bg-card rounded-2xl border p-6 shadow-sm">
        <div className="border-border flex flex-wrap items-center justify-between gap-3 border-b pb-4">
          <div>
            <p className="text-muted-foreground text-xs font-medium uppercase tracking-wider">Hosted Checkout</p>
            <h1 className="text-foreground mt-1 font-mono text-sm">{data.id}</h1>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium capitalize ${statusStyle(data.status)}`}
          >
            {isPaid ? <CheckCircle2 className="h-3.5 w-3.5" /> : <Clock className="h-3.5 w-3.5" />}
            {data.status}
          </span>
        </div>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3.5">
            <TokenIcon token={data.token} size={44} />
            <div>
              <p className="text-muted-foreground text-xs">Amount Due · {chainName}</p>
              <p className="text-foreground mt-0.5 font-mono text-2xl font-semibold">
                {displayAmount} {data.token}
              </p>
              <p className="text-muted-foreground mt-0.5 text-xs">
                ≈ {data.pricing.fiat.amount} {data.pricing.fiat.currency}
              </p>
            </div>
          </div>

          {!isPaid && !isExpired ? (
            <div className="border-border bg-muted/60 rounded-xl border px-3.5 py-2 text-right">
              <p className="text-muted-foreground text-[11px] font-medium uppercase tracking-wider">Expires in</p>
              <p className="text-primary font-mono text-base font-semibold dark:text-blue-300">
                {formatCountdown(remainingMs)}
              </p>
            </div>
          ) : null}
        </div>

        {!isPaid && !isExpired ? (
          <div className="border-border bg-muted/40 mt-5 flex flex-col items-center rounded-xl border p-4">
            <QrCode
              value={paymentUri}
              size={168}
              label={`Payment QR code for ${displayAmount} ${data.token} on ${chainName}`}
            />
            <p className="text-muted-foreground mt-2.5 text-center text-xs">
              Scan with your wallet to pay {displayAmount} {data.token} on {chainName}
            </p>
          </div>
        ) : null}

        <div className="mt-6 space-y-3">
          <div className="border-border bg-muted/40 rounded-xl border p-3.5">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-muted-foreground text-xs">Deposit Address</p>
                <p className="text-foreground mt-1 break-all font-mono text-xs">{data.address}</p>
              </div>
              <CopyButton value={data.address} label="deposit address" />
            </div>
          </div>

          <div className="border-border bg-muted/40 rounded-xl border p-3.5">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-muted-foreground text-xs">Exact Crypto Amount</p>
                <p className="text-foreground mt-1 font-mono text-sm font-medium">
                  {displayAmount} {data.token}
                </p>
              </div>
              <CopyButton value={displayAmount} label="crypto amount" />
            </div>
          </div>

          {data.meta.memo ? (
            <div className="rounded-xl border border-amber-600/30 bg-amber-500/10 p-3.5">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-medium text-amber-800 dark:text-amber-300">
                    Required Memo / Destination Tag
                  </p>
                  <p className="mt-1 font-mono text-sm font-semibold text-amber-950 dark:text-amber-100">
                    {data.meta.memo}
                  </p>
                </div>
                <CopyButton value={data.meta.memo} label="memo tag" />
              </div>
            </div>
          ) : null}
        </div>

        <div className="mt-6 grid grid-cols-3 gap-3">
          <div className="border-border bg-muted/40 rounded-xl border p-3">
            <p className="text-muted-foreground text-[11px]">Confirmed</p>
            <p className="text-success mt-1 font-mono text-xs font-semibold">{displayConfirmed}</p>
          </div>
          <div className="border-border bg-muted/40 rounded-xl border p-3">
            <p className="text-muted-foreground text-[11px]">Pending</p>
            <p className="text-primary mt-1 font-mono text-xs font-semibold dark:text-blue-300">{displayPending}</p>
          </div>
          <div className="border-border bg-muted/40 rounded-xl border p-3">
            <p className="text-muted-foreground text-[11px]">Remaining</p>
            <p className="text-foreground mt-1 font-mono text-xs font-semibold">{displayRemaining}</p>
          </div>
        </div>

        <div className="border-border mt-6 border-t pt-5">
          <h2 className="text-muted-foreground text-xs font-semibold uppercase tracking-wider">
            Detected Transactions
          </h2>
          {data.txs.length === 0 ? (
            <p className="text-muted-foreground mt-3 text-xs">Waiting for incoming on-chain transfer...</p>
          ) : (
            <ul className="mt-3 space-y-2">
              {data.txs.map((tx) => {
                const explorerUrl = TokenService.getExplorerTxUrl(tx.txid, data.blockchain)
                return (
                  <li
                    key={tx.id}
                    className="border-border bg-muted/40 flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs"
                  >
                    <div className="min-w-0">
                      <a
                        href={explorerUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-primary inline-flex items-center gap-1 font-mono hover:underline dark:text-blue-300"
                      >
                        {truncateMiddle(tx.txid, 10, 8)}
                        <ExternalLink className="h-3 w-3" />
                      </a>
                      <p className="text-muted-foreground mt-0.5 text-[11px] capitalize">{tx.status}</p>
                    </div>
                    <span className="text-foreground font-mono font-medium">
                      {formatCryptoAmountUp(tx.amount)} {data.token}
                    </span>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </section>
    </main>
  )
}
