import { BrandMark } from "@/components/brand-logo"
import { ThemeToggle } from "@/components/theme-context"
import { ArrowRight, ShieldCheck, Wallet, Webhook } from "lucide-react"
import Link from "next/link"

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-4xl flex-col items-center justify-center px-6 py-16">
      <div className="mb-8 flex w-full justify-end">
        <ThemeToggle />
      </div>

      <BrandMark size={56} className="mb-5 shadow-md" />
      <div className="border-primary/25 bg-primary/10 text-primary mb-3 inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium dark:text-blue-300">
        <ShieldCheck className="h-3.5 w-3.5" />
        Self-Hosted Multi-Chain Gateway v2
      </div>

      <h1 className="text-foreground text-center text-4xl font-bold tracking-tight sm:text-5xl">
        <span className="text-primary dark:text-blue-400">0x</span>Pay
      </h1>
      <p className="text-muted-foreground mt-4 max-w-xl text-center text-base">
        Non-custodial cryptocurrency payment infrastructure powered by a double-entry ledger, PostgreSQL queues, and
        modular adapters across 15 blockchains.
      </p>

      <div className="mt-8 flex flex-wrap items-center justify-center gap-4">
        <Link
          href="/admin"
          className="bg-primary text-primary-foreground hover:bg-primary-hover inline-flex items-center gap-2 rounded-xl px-5 py-3 text-sm font-medium transition"
        >
          Open Admin Console
          <ArrowRight className="h-4 w-4" />
        </Link>
        <Link
          href="/sign-in"
          className="border-border bg-card text-foreground hover:bg-muted inline-flex items-center gap-2 rounded-xl border px-5 py-3 text-sm font-medium transition"
        >
          Admin Sign In
        </Link>
      </div>

      <div className="mt-14 grid w-full grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="border-border bg-card shadow-xs rounded-2xl border p-5">
          <ShieldCheck className="text-success h-5 w-5" />
          <h2 className="text-foreground mt-3 text-sm font-semibold">Double-Entry Ledger</h2>
          <p className="text-muted-foreground mt-1 text-xs">
            Append-only minor-unit accounting with deterministic locking and idempotent reorg reversals.
          </p>
        </div>
        <div className="border-border bg-card shadow-xs rounded-2xl border p-5">
          <Wallet className="text-primary h-5 w-5" />
          <h2 className="text-foreground mt-3 text-sm font-semibold">7 Chain Families</h2>
          <p className="text-muted-foreground mt-1 text-xs">
            EVM, Bitcoin/UTXO, Solana, TRON, TON, Ripple, and modular Monero behind one ChainAdapter contract.
          </p>
        </div>
        <div className="border-border bg-card shadow-xs rounded-2xl border p-5">
          <Webhook className="text-primary h-5 w-5" />
          <h2 className="text-foreground mt-3 text-sm font-semibold">v1 API Compatible</h2>
          <p className="text-muted-foreground mt-1 text-xs">
            Drop-in Invoice, Charge, and HMAC-SHA256 Webhook compatibility with optional Idempotency-Key.
          </p>
        </div>
      </div>
    </main>
  )
}
