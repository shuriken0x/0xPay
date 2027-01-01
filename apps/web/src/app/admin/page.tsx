"use client"

import { useCurrency } from "@/components/currency-context"
import { TokenIcon } from "@/components/token-asset-badge"
import { webApi } from "@/lib/api"
import { formatCryptoAmountUp } from "@/lib/format"
import { BlockchainFormat } from "@share"
import { useQuery } from "@tanstack/react-query"
import { AlertTriangle, ArrowRight, CheckCircle2, Loader2, Minus, TrendingDown, TrendingUp } from "lucide-react"
import Link from "next/link"
import { AdminPageHeader } from "./ui/shell/admin-page-header"

const QUICK_LINKS = [
  { href: "/admin/projects", label: "Manage Projects", desc: "API credentials, tolerances & webhooks" },
  { href: "/admin/invoices", label: "Browse Invoices", desc: "Filter by status, chain, token & checkout links" },
  {
    href: "/admin/transactions",
    label: "On-Chain Transactions",
    desc: "Incoming transfers, confirmations & explorer links",
  },
  {
    href: "/admin/treasury",
    label: "Treasury & Forwarding",
    desc: "Cold vaults, sweeping thresholds & energy funding",
  },
] as const

type TrendTone = "positive" | "negative" | "warning" | "neutral"

const TREND_TONE_CLASSES: Record<TrendTone, string> = {
  positive:
    "border-emerald-600/20 bg-emerald-500/10 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300",
  negative:
    "border-rose-600/20 bg-rose-500/10 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-300",
  warning:
    "border-amber-600/25 bg-amber-500/10 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-300",
  neutral: "border-border bg-muted text-muted-foreground",
}

function TrendPill({ label, tone }: { label: string; tone: TrendTone }) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${TREND_TONE_CLASSES[tone]}`}
    >
      {tone === "positive" ? (
        <TrendingUp className="h-3 w-3 shrink-0" />
      ) : tone === "negative" ? (
        <TrendingDown className="h-3 w-3 shrink-0" />
      ) : (
        <Minus className="h-3 w-3 shrink-0" />
      )}
      {label}
    </span>
  )
}

function InflowSparkline({ series }: { series: Array<{ day: string; fiat: string }> }) {
  if (series.length < 2) return null

  const values = series.map((p) => Number(p.fiat) || 0)
  const max = Math.max(...values, 1)
  const width = 320
  const height = 48
  const padX = 4
  const padY = 5
  const stepX = (width - padX * 2) / (values.length - 1)

  const coords = values.map((v, idx) => {
    const x = padX + idx * stepX
    const y = height - padY - (v / max) * (height - padY * 2)
    return { x, y }
  })

  const linePath = coords.map((p, idx) => `${idx === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")
  const areaPath = `${linePath} L${(width - padX).toFixed(1)},${height} L${padX},${height} Z`

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="h-12 w-full overflow-visible"
      role="img"
      aria-label="7-day confirmed inflow trend"
    >
      <defs>
        <linearGradient id="inflowSparkGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="currentColor" stopOpacity="0.24" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0.0" />
        </linearGradient>
      </defs>
      <path d={areaPath} fill="url(#inflowSparkGrad)" className="text-primary" />
      <path
        d={linePath}
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="text-primary"
      />
      {coords.map((pt, i) => (
        <circle
          key={series[i].day}
          cx={pt.x}
          cy={pt.y}
          r={i === coords.length - 1 ? 3.5 : 2}
          className={i === coords.length - 1 ? "fill-primary" : "fill-primary/65"}
        />
      ))}
    </svg>
  )
}

export default function AdminDashboardPage() {
  const { currency, formatFiat } = useCurrency()

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["admin", "overview", currency],
    queryFn: () => webApi.getOverview(currency),
    refetchInterval: 30_000,
  })

  if (isLoading) {
    return (
      <div className="text-muted-foreground flex items-center gap-3 py-16 text-sm">
        <Loader2 className="text-primary h-4 w-4 animate-spin" />
        Loading dashboard metrics...
      </div>
    )
  }

  if (isError || !data) {
    return (
      <div className="border-destructive/30 bg-destructive/10 text-destructive rounded-2xl border p-6 text-sm">
        <p>Failed to load gateway overview.</p>
        <button
          type="button"
          onClick={() => void refetch()}
          className="border-destructive/40 hover:bg-destructive/15 mt-3 rounded-lg border px-3 py-1.5 text-xs font-medium"
        >
          Retry
        </button>
      </div>
    )
  }

  const dyn = data.dynamics
  const balanceDeltaTone: TrendTone =
    dyn.balanceDeltaPercent24h > 0 ? "positive" : dyn.balanceDeltaPercent24h < 0 ? "negative" : "neutral"
  const balanceDeltaLabel =
    dyn.balanceDeltaPercent24h > 0
      ? `+${dyn.balanceDeltaPercent24h}% (24h)`
      : dyn.balanceDeltaPercent24h < 0
        ? `${dyn.balanceDeltaPercent24h}% (24h)`
        : "0% (24h)"

  const metricCards: Array<{
    label: string
    value: number
    href: string
    trendLabel: string
    trendTone: TrendTone
    subtext: string
  }> = [
    {
      label: "Projects",
      value: data.counts.projects,
      href: "/admin/projects",
      trendLabel: dyn.projects.newLast7d > 0 ? `+${dyn.projects.newLast7d} (7d)` : "No new (7d)",
      trendTone: dyn.projects.newLast7d > 0 ? "positive" : "neutral",
      subtext: "Active API integrations",
    },
    {
      label: "Invoices",
      value: data.counts.invoices,
      href: "/admin/invoices",
      trendLabel: dyn.invoices.last24h > 0 ? `+${dyn.invoices.last24h} (24h)` : "0 (24h)",
      trendTone: dyn.invoices.last24h > 0 ? "positive" : "neutral",
      subtext: `${dyn.invoices.paidRatePercent}% conversion (${dyn.invoices.paidCount} paid)`,
    },
    {
      label: "Charges",
      value: data.counts.charges,
      href: "/admin/charges",
      trendLabel: dyn.charges.last24h > 0 ? `+${dyn.charges.last24h} (24h)` : "0 (24h)",
      trendTone: dyn.charges.last24h > 0 ? "positive" : "neutral",
      subtext: `${dyn.charges.activeWallets} active HD wallets`,
    },
    {
      label: "Transactions",
      value: data.counts.deposits,
      href: "/admin/transactions",
      trendLabel: dyn.deposits.last24h > 0 ? `+${dyn.deposits.last24h} (24h)` : "0 (24h)",
      trendTone: dyn.deposits.last24h > 0 ? "positive" : "neutral",
      subtext:
        dyn.deposits.pendingCount > 0
          ? `${dyn.deposits.pendingCount} pending confirmation`
          : `${dyn.deposits.confirmedCount} confirmed`,
    },
    {
      label: "Webhooks",
      value: data.counts.webhooks,
      href: "/admin/webhooks",
      trendLabel:
        dyn.webhooks.retryingCount > 0
          ? `${dyn.webhooks.retryingCount} retrying`
          : `${dyn.webhooks.deliveryRatePercent}% delivered`,
      trendTone: dyn.webhooks.retryingCount > 0 ? "warning" : dyn.webhooks.deliveredCount > 0 ? "positive" : "neutral",
      subtext: `${dyn.webhooks.deliveredCount}/${data.counts.webhooks} delivered`,
    },
    {
      label: "Treasury Sweeps",
      value: data.counts.sweeps,
      href: "/admin/treasury",
      trendLabel:
        dyn.treasury.activeSweeps > 0
          ? `${dyn.treasury.activeSweeps} active`
          : dyn.treasury.sweepsLast24h > 0
            ? `+${dyn.treasury.sweepsLast24h} (24h)`
            : "Idle",
      trendTone: dyn.treasury.activeSweeps > 0 ? "warning" : dyn.treasury.sweepsLast24h > 0 ? "positive" : "neutral",
      subtext:
        dyn.treasury.activeFundings > 0
          ? `${dyn.treasury.finishedSweeps} finished · ${dyn.treasury.activeFundings} funding active`
          : `${dyn.treasury.finishedSweeps} finished`,
    },
  ]

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="Dashboard"
        description="Real-time operational overview, 24h/7d dynamics, balances, and ledger integrity."
      />

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <div className="border-border bg-card shadow-xs flex flex-col justify-between rounded-2xl border p-5 xl:col-span-4">
          <div>
            <div className="flex items-center justify-between gap-2">
              <p className="text-muted-foreground text-xs font-medium">Total Confirmed Balance ({data.currency})</p>
              <TrendPill label={balanceDeltaLabel} tone={balanceDeltaTone} />
            </div>
            <p className="text-foreground mt-2 font-mono text-3xl font-semibold tracking-tight">
              {formatFiat(data.totalBalanceFiat, data.currency, data.currency)}
            </p>
            <p className="text-muted-foreground mt-1 text-xs">
              24h inflow:{" "}
              <span className="text-foreground font-mono font-medium">
                +{formatFiat(dyn.inflow24hFiat, data.currency, data.currency)}
              </span>
            </p>
          </div>
          <div className="mt-4">
            <InflowSparkline series={dyn.dailyInflow7d} />
            <div className="text-muted-foreground mt-1 flex items-center justify-between text-[10px]">
              <span>{dyn.dailyInflow7d[0]?.day ?? ""}</span>
              <span>7-day inflow volume</span>
              <span>Today</span>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:col-span-8">
          {metricCards.map((item) => (
            <Link
              key={item.label}
              href={item.href}
              className="border-border bg-card shadow-xs hover:border-primary/40 flex flex-col justify-between rounded-2xl border p-4"
            >
              <div className="flex items-center justify-between gap-2">
                <p className="text-muted-foreground text-xs font-medium">{item.label}</p>
                <TrendPill label={item.trendLabel} tone={item.trendTone} />
              </div>
              <p className="text-foreground mt-2.5 font-mono text-2xl font-semibold">{item.value}</p>
              <p className="text-muted-foreground mt-1.5 text-[11px]">{item.subtext}</p>
            </Link>
          ))}
        </div>
      </div>

      <section className="border-border bg-card shadow-xs rounded-2xl border p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-foreground text-sm font-semibold">Double-Entry Ledger Integrity</h2>
            <p className="text-muted-foreground mt-1 text-xs">
              Live invariant check across all journal transactions, entries, and cached account balances.
            </p>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium ${
              data.ledgerIntegrity.ok
                ? "border-emerald-600/20 bg-emerald-500/10 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300"
                : "border-rose-600/20 bg-rose-500/10 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-300"
            }`}
          >
            {data.ledgerIntegrity.ok ? (
              <CheckCircle2 className="h-3.5 w-3.5" />
            ) : (
              <AlertTriangle className="h-3.5 w-3.5" />
            )}
            {data.ledgerIntegrity.ok ? "Balanced (0 violations)" : "Integrity Alert"}
          </span>
        </div>

        <div className="mt-4 grid grid-cols-3 gap-3 text-xs">
          <div className="border-border bg-muted/60 rounded-xl border p-3">
            <p className="text-muted-foreground">Unbalanced Txs</p>
            <p className="text-foreground mt-1 font-mono text-base font-semibold">
              {data.ledgerIntegrity.unbalancedCount}
            </p>
          </div>
          <div className="border-border bg-muted/60 rounded-xl border p-3">
            <p className="text-muted-foreground">Balance Mismatches</p>
            <p className="text-foreground mt-1 font-mono text-base font-semibold">
              {data.ledgerIntegrity.mismatchCount}
            </p>
          </div>
          <div className="border-border bg-muted/60 rounded-xl border p-3">
            <p className="text-muted-foreground">Negative Violations</p>
            <p className="text-foreground mt-1 font-mono text-base font-semibold">
              {data.ledgerIntegrity.negativeCount}
            </p>
          </div>
        </div>
      </section>

      <section className="border-border bg-card shadow-xs rounded-2xl border p-5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-foreground text-sm font-semibold">Aggregated Wallet Balances</h2>
          <span className="text-muted-foreground text-xs">Valued in {data.currency}</span>
        </div>
        {data.walletBalances.length === 0 ? (
          <p className="text-muted-foreground mt-3 text-xs">No confirmed balances recorded yet.</p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-border text-muted-foreground border-b">
                <tr>
                  <th className="py-2 pr-4 font-semibold uppercase tracking-wider">Asset</th>
                  <th className="py-2 pr-4 font-semibold uppercase tracking-wider">Balance</th>
                  <th className="py-2 font-semibold uppercase tracking-wider">Valuation ({data.currency})</th>
                </tr>
              </thead>
              <tbody className="divide-border divide-y">
                {data.walletBalances.map((row) => (
                  <tr key={`${row.blockchain}:${row.token}`}>
                    <td className="py-3 pr-4">
                      <div className="flex items-center gap-2.5">
                        <TokenIcon token={row.token} size={28} />
                        <div>
                          <p className="text-foreground font-semibold">{row.token}</p>
                          <p className="text-muted-foreground text-[11px]">
                            {BlockchainFormat[row.blockchain] ?? row.blockchain}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="text-foreground py-3 pr-4 font-mono text-sm font-medium">
                      {formatCryptoAmountUp(row.balance)} {row.token}
                    </td>
                    <td className="text-success py-3 font-mono text-sm font-semibold">
                      {formatFiat(row.fiatValue, data.currency, data.currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {QUICK_LINKS.map((card) => (
          <Link
            key={card.href}
            href={card.href}
            className="border-border bg-card shadow-xs hover:border-primary/50 group rounded-2xl border p-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-foreground text-sm font-semibold">{card.label}</h3>
              <ArrowRight className="text-muted-foreground group-hover:text-primary h-4 w-4" />
            </div>
            <p className="text-muted-foreground mt-1.5 text-xs">{card.desc}</p>
          </Link>
        ))}
      </div>
    </div>
  )
}
