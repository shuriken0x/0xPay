"use client"

import { BrandLogo } from "@/components/brand-logo"
import { CurrencySwitcher } from "@/components/currency-context"
import { ThemeToggle } from "@/components/theme-context"
import { webApi } from "@/lib/api"
import { useAuth } from "@/lib/auth/auth-context"
import { useQueryClient } from "@tanstack/react-query"
import { LogOut, Menu } from "lucide-react"
import Link from "next/link"
import { usePathname, useRouter } from "next/navigation"
import { useSidebar } from "./sidebar-provider"

function resolveSectionTitle(pathname: string): string {
  if (pathname === "/admin") return "Dashboard"
  if (pathname.startsWith("/admin/projects")) return "Projects"
  if (pathname.startsWith("/admin/invoices")) return "Invoices"
  if (pathname.startsWith("/admin/charges")) return "Charges"
  if (pathname.startsWith("/admin/transactions") || pathname.startsWith("/admin/deposits")) return "Transactions"
  if (pathname.startsWith("/admin/ledger")) return "Double-Entry Ledger"
  if (pathname.startsWith("/admin/treasury")) return "Treasury & Forwarding"
  if (pathname.startsWith("/admin/webhooks")) return "Webhooks"
  if (pathname.startsWith("/admin/networks")) return "Networks"
  return "Admin Console"
}

export function AdminHeader({ email }: { email: string }) {
  const pathname = usePathname()
  const router = useRouter()
  const queryClient = useQueryClient()
  const { clearAuthenticated } = useAuth()
  const { toggle } = useSidebar()

  const handleSignOut = async () => {
    try {
      await webApi.signOut()
    } finally {
      clearAuthenticated()
      queryClient.clear()
      router.push("/sign-in")
      router.refresh()
    }
  }

  return (
    <header className="border-border bg-background/95 sticky top-0 z-20 h-14 shrink-0 border-b backdrop-blur">
      <div className="flex h-full items-center justify-between px-4 lg:px-8">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={toggle}
            aria-label="Toggle navigation menu"
            className="border-border bg-card text-muted-foreground hover:text-foreground inline-flex h-8 w-8 items-center justify-center rounded-lg border lg:hidden"
          >
            <Menu className="h-4 w-4" />
          </button>

          <Link href="/admin" className="inline-flex items-center lg:hidden">
            <BrandLogo size={26} />
          </Link>

          <span className="text-muted-foreground hidden text-xs font-medium lg:inline">
            {resolveSectionTitle(pathname)}
          </span>
        </div>

        <div className="flex items-center gap-2.5">
          <CurrencySwitcher />
          <ThemeToggle />
          <span className="text-muted-foreground hidden text-xs md:inline">{email}</span>
          <button
            type="button"
            onClick={() => void handleSignOut()}
            className="border-border bg-card text-foreground hover:bg-muted inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign Out
          </button>
        </div>
      </div>
    </header>
  )
}
