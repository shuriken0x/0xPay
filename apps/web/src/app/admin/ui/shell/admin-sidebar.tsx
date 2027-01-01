"use client"

import { BrandLogo } from "@/components/brand-logo"
import { useCurrency } from "@/components/currency-context"
import { webApi } from "@/lib/api"
import { useQuery } from "@tanstack/react-query"
import {
  AlertTriangle,
  ArrowLeftRight,
  BookOpen,
  CheckCircle2,
  FolderKanban,
  Fuel,
  Globe,
  LayoutDashboard,
  Receipt,
  Wallet,
  Webhook,
  X,
} from "lucide-react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { useSidebar } from "./sidebar-provider"

const NAV_ITEMS = [
  { href: "/admin", label: "Dashboard", icon: LayoutDashboard, exact: true },
  { href: "/admin/projects", label: "Projects", icon: FolderKanban },
  { href: "/admin/invoices", label: "Invoices", icon: Receipt },
  { href: "/admin/charges", label: "Charges", icon: Wallet },
  { href: "/admin/transactions", label: "Transactions", icon: ArrowLeftRight },
  { href: "/admin/ledger", label: "Ledger", icon: BookOpen },
  { href: "/admin/treasury", label: "Treasury", icon: Fuel },
  { href: "/admin/webhooks", label: "Webhooks", icon: Webhook },
  { href: "/admin/networks", label: "Networks", icon: Globe },
] as const

function NavLinks({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname()
  const { currency } = useCurrency()
  const overviewQuery = useQuery({
    queryKey: ["admin", "overview", currency],
    queryFn: () => webApi.getOverview(currency),
    refetchInterval: 30_000,
  })

  const integrityOk = overviewQuery.data?.ledgerIntegrity.ok

  return (
    <div className="flex min-h-0 flex-1 flex-col justify-between p-3">
      <nav className="flex flex-col gap-0.5 overflow-y-auto" aria-label="Admin navigation">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon
          const active = "exact" in item && item.exact ? pathname === item.href : pathname.startsWith(item.href)
          return (
            <Link
              key={item.href}
              href={item.href}
              onClick={onNavigate}
              className={`flex items-center gap-3 rounded-xl px-3 py-2 text-sm font-medium ${
                active
                  ? "bg-primary text-primary-foreground shadow-xs"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground"
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span className="flex-1 truncate">{item.label}</span>
            </Link>
          )
        })}
      </nav>

      <div className="border-border bg-muted/60 mt-4 rounded-xl border p-3">
        <p className="text-muted-foreground text-[11px] font-medium uppercase tracking-wider">Ledger Audit</p>
        {integrityOk === undefined ? (
          <p className="text-muted-foreground mt-1 text-xs">Checking…</p>
        ) : integrityOk ? (
          <p className="text-success mt-1 inline-flex items-center gap-1.5 text-xs font-medium">
            <CheckCircle2 className="h-3.5 w-3.5" />
            Balanced (0 violations)
          </p>
        ) : (
          <p className="text-destructive mt-1 inline-flex items-center gap-1.5 text-xs font-medium">
            <AlertTriangle className="h-3.5 w-3.5" />
            Integrity alert
          </p>
        )}
      </div>
    </div>
  )
}

export function AdminSidebar() {
  const { isOpen, close } = useSidebar()

  return (
    <>
      <aside className="border-border bg-background hidden w-60 shrink-0 border-r lg:block">
        <div className="sticky top-0 flex h-dvh flex-col">
          <div className="border-border flex h-14 shrink-0 items-center gap-2.5 border-b px-4">
            <Link href="/admin" className="inline-flex items-center">
              <BrandLogo size={26} />
            </Link>
            <span className="border-border bg-muted text-muted-foreground rounded-md border px-2 py-0.5 text-[11px] font-medium">
              Admin
            </span>
          </div>
          <NavLinks />
        </div>
      </aside>

      {isOpen ? (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="fixed inset-0 bg-black/40 backdrop-blur-[1px]" aria-hidden onClick={close} />
          <aside
            aria-label="Mobile navigation"
            className="border-border bg-background fixed inset-y-0 left-0 z-50 flex w-64 flex-col border-r shadow-2xl"
          >
            <div className="border-border flex h-14 shrink-0 items-center justify-between border-b px-4">
              <Link href="/admin" onClick={close} className="inline-flex items-center gap-2">
                <BrandLogo size={24} />
              </Link>
              <button
                type="button"
                onClick={close}
                aria-label="Close navigation menu"
                className="text-muted-foreground hover:bg-muted hover:text-foreground inline-flex h-8 w-8 items-center justify-center rounded-lg"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <NavLinks onNavigate={close} />
          </aside>
        </div>
      ) : null}
    </>
  )
}
