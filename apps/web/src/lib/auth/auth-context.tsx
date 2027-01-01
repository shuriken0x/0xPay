"use client"

import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react"
import { AuthClient, type AuthUser, type SessionTokensResult } from "./auth-client"

export type AuthStatus = "authenticated" | "unauthenticated"

interface AuthContextValue {
  user: AuthUser | null
  status: AuthStatus
  setAuthenticated: (result: SessionTokensResult) => void
  clearAuthenticated: () => void
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ initialUser, children }: { initialUser: AuthUser | null; children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(initialUser)

  const setAuthenticated = useCallback((result: SessionTokensResult) => {
    AuthClient.setAccessToken(result.accessToken)
    setUser(result.user)
  }, [])

  const clearAuthenticated = useCallback(() => {
    AuthClient.removeAccessToken()
    setUser(null)
  }, [])

  useEffect(() => {
    AuthClient.onSessionLost = () => {
      setUser(null)
    }
    AuthClient.onSessionRestored = (restoredUser) => {
      setUser(restoredUser)
    }
    return () => {
      AuthClient.onSessionLost = null
      AuthClient.onSessionRestored = null
    }
  }, [])

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      status: user ? "authenticated" : "unauthenticated",
      setAuthenticated,
      clearAuthenticated,
    }),
    [user, setAuthenticated, clearAuthenticated],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext)
  if (!ctx) {
    throw new Error("useAuth must be used inside AuthProvider")
  }
  return ctx
}

export function useAuthStatus(): AuthStatus {
  return useAuth().status
}
