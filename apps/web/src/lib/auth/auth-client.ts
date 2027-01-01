import type { Role } from "@share/entities"
import { decodeJwt } from "jose"
import ms from "ms"

export interface AuthUser {
  id: string
  email: string
  role: Role
  banned: boolean
  createdAt: string
}

export interface SessionTokensResult {
  accessToken: string
  user: AuthUser
}

export class SessionInvalidatedError extends Error {
  constructor() {
    super("Session was invalidated while token refresh was in flight")
    this.name = "SessionInvalidatedError"
  }
}

export function safeNextPath(raw: string | null | undefined, fallback = "/admin"): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//")) {
    return fallback
  }
  return raw
}

/**
 * Manages browser short-lived JWT caching, single-flight + cross-tab Web Lock refresh
 * backed by the httpOnly PostgreSQL session cookie, and session-epoch invalidation.
 */
export class AuthClient {
  static readonly accessTokenKey = "0xpay-access-token"
  static onSessionLost: (() => void) | null = null
  static onSessionRestored: ((user: AuthUser) => void) | null = null

  private static refreshPromise: Promise<string> | null = null
  private static sessionEpoch = 0
  private static clockSkewMs = 0

  static setAccessToken(token: string): void {
    AuthClient.updateClockSkew(token)
    if (typeof window !== "undefined") {
      localStorage.setItem(AuthClient.accessTokenKey, token)
    }
  }

  static removeAccessToken(): void {
    AuthClient.sessionEpoch += 1
    if (typeof window !== "undefined") {
      localStorage.removeItem(AuthClient.accessTokenKey)
    }
  }

  static async getAccessToken(): Promise<string> {
    const token = typeof window !== "undefined" ? localStorage.getItem(AuthClient.accessTokenKey) : null
    if (token && !AuthClient.isTokenExpired(token)) {
      return token
    }
    return AuthClient.refreshAccessToken(token)
  }

  static refreshAccessToken(rejectedToken: string | null): Promise<string> {
    if (!AuthClient.refreshPromise) {
      const epoch = AuthClient.sessionEpoch
      const promise = AuthClient.refreshWithLock(rejectedToken, epoch).finally(() => {
        if (AuthClient.refreshPromise === promise) {
          AuthClient.refreshPromise = null
        }
      })
      AuthClient.refreshPromise = promise
    }
    return AuthClient.refreshPromise
  }

  static dropSessionIfTokenIs(token: string | null): void {
    if (typeof window === "undefined" || !token) return
    if (localStorage.getItem(AuthClient.accessTokenKey) !== token) return
    AuthClient.removeAccessToken()
    AuthClient.onSessionLost?.()
  }

  private static async refreshWithLock(rejectedToken: string | null, epoch: number): Promise<string> {
    const run = async (): Promise<string> => {
      AuthClient.assertSameSession(epoch)
      const current = typeof window !== "undefined" ? localStorage.getItem(AuthClient.accessTokenKey) : null
      if (current && current !== rejectedToken && !AuthClient.isTokenExpired(current)) {
        return current
      }
      return AuthClient.doRefresh(epoch)
    }

    const locks = typeof navigator !== "undefined" ? navigator.locks : undefined
    if (!locks) {
      return run()
    }

    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), 15_000)
    try {
      return await locks.request("0xpay-auth-refresh", { signal: controller.signal }, run)
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        return run()
      }
      throw error
    } finally {
      window.clearTimeout(timer)
    }
  }

  private static async doRefresh(epoch: number): Promise<string> {
    const res = await fetch("/api/auth/refresh-token", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    })

    if (!res.ok) {
      if ((res.status === 401 || res.status === 403) && epoch === AuthClient.sessionEpoch) {
        AuthClient.removeAccessToken()
        AuthClient.onSessionLost?.()
      }
      throw new Error(`Token refresh failed with HTTP ${res.status}`)
    }

    const data = (await res.json()) as SessionTokensResult
    AuthClient.assertSameSession(epoch)
    AuthClient.setAccessToken(data.accessToken)
    AuthClient.onSessionRestored?.(data.user)
    return data.accessToken
  }

  private static assertSameSession(epoch: number): void {
    if (epoch !== AuthClient.sessionEpoch) {
      throw new SessionInvalidatedError()
    }
  }

  private static updateClockSkew(token: string): void {
    try {
      const { iat } = decodeJwt(token)
      if (typeof iat === "number") {
        AuthClient.clockSkewMs = iat * 1000 - Date.now()
      }
    } catch {
      // keep previous skew
    }
  }

  private static isTokenExpired(token: string): boolean {
    try {
      const { exp } = decodeJwt(token)
      if (typeof exp !== "number") return false
      return exp * 1000 - ms("15s") <= Date.now() + AuthClient.clockSkewMs
    } catch {
      return true
    }
  }
}
