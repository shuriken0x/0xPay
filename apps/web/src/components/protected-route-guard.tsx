"use client"

import { useAuthStatus } from "@/lib/auth/auth-context"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { useEffect } from "react"

/**
 * Watches client auth status inside protected route layouts (`/admin/*`).
 * Redirects back to `loginPath` with `redirectTo` if the session expires or signs out mid-session.
 */
export function ProtectedRouteGuard({ loginPath }: { loginPath: string }) {
  const status = useAuthStatus()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const router = useRouter()

  useEffect(() => {
    if (status !== "unauthenticated") {
      return
    }
    const query = searchParams.toString()
    const currentPath = query ? `${pathname}?${query}` : pathname
    const params = new URLSearchParams({ redirectTo: currentPath })
    router.replace(`${loginPath}?${params.toString()}`)
  }, [status, loginPath, pathname, router, searchParams])

  return null
}
