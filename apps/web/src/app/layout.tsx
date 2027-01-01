import { Providers } from "@/components/providers"
import { resolveInitialUser } from "@/lib/server-auth"
import type { Metadata } from "next"
import type { ReactNode } from "react"
import "./globals.css"

export const metadata: Metadata = {
  title: {
    default: "0xPay — Multi-Chain Crypto Payment Gateway",
    template: "%s | 0xPay",
  },
  description: "Self-hosted non-custodial multi-chain cryptocurrency payment gateway with double-entry ledger.",
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const initialUser = await resolveInitialUser()

  return (
    <html lang="en">
      <body className="min-h-screen antialiased">
        <Providers initialUser={initialUser}>{children}</Providers>
      </body>
    </html>
  )
}
