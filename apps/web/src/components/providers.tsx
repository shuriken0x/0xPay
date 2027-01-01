"use client"

import { CurrencyProvider } from "@/components/currency-context"
import { ThemeProvider } from "@/components/theme-context"
import type { AuthUser } from "@/lib/auth/auth-client"
import { AuthProvider, useAuthStatus } from "@/lib/auth/auth-context"
import { keepPreviousData, QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query"
import { type ReactNode, useEffect, useState } from "react"

function AuthCacheSync() {
  const queryClient = useQueryClient()
  const status = useAuthStatus()

  useEffect(() => {
    if (status === "unauthenticated") {
      queryClient.clear()
    }
  }, [status, queryClient])

  return null
}

export function Providers({ initialUser, children }: { initialUser: AuthUser | null; children: ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 15_000,
            refetchOnWindowFocus: false,
            placeholderData: keepPreviousData,
          },
        },
      }),
  )

  return (
    <ThemeProvider>
      <AuthProvider initialUser={initialUser}>
        <QueryClientProvider client={queryClient}>
          <CurrencyProvider>
            <AuthCacheSync />
            {children}
          </CurrencyProvider>
        </QueryClientProvider>
      </AuthProvider>
    </ThemeProvider>
  )
}
