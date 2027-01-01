import { getSessionCookieName } from "@share"
import { cookies } from "next/headers"
import { cache } from "react"
import type { AuthUser } from "./auth/auth-client"

function getInternalApiBaseUrl(): string {
  const url = process.env.API_INTERNAL_URL?.trim() || "http://127.0.0.1:8020"
  return url.replace(/\/+$/, "")
}

/**
 * Resolves the currently authenticated user on the Next.js server during SSR
 * using the httpOnly session cookie. Deduplicated per request via React `cache`.
 */
export const resolveInitialUser = cache(async (): Promise<AuthUser | null> => {
  const cookieStore = await cookies()
  const sessionCookie = cookieStore.get(getSessionCookieName())
  if (!sessionCookie?.value) {
    return null
  }

  try {
    const response = await fetch(`${getInternalApiBaseUrl()}/api/auth/get-me-by-session`, {
      method: "GET",
      headers: {
        Cookie: `${sessionCookie.name}=${sessionCookie.value}`,
      },
      cache: "no-store",
    })
    if (!response.ok) {
      return null
    }
    const data = (await response.json()) as AuthUser | null
    return data && typeof data === "object" && "id" in data ? data : null
  } catch {
    return null
  }
})
