"use client"

import { BrandLogo } from "@/components/brand-logo"
import { ThemeToggle } from "@/components/theme-context"
import { HttpApiError, webApi } from "@/lib/api"
import { safeNextPath } from "@/lib/auth/auth-client"
import { useAuth } from "@/lib/auth/auth-context"
import { Loader2 } from "lucide-react"
import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"
import { type FormEvent, Suspense, useState } from "react"

function SignInForm() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { setAuthenticated } = useAuth()
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [rememberMe, setRememberMe] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError(null)
    setSubmitting(true)
    try {
      const result = await webApi.signIn(email, password, rememberMe)
      setAuthenticated(result)
      const target = safeNextPath(searchParams.get("redirectTo"), "/admin")
      router.push(target)
      router.refresh()
    } catch (err) {
      setError(err instanceof HttpApiError ? err.message : "Failed to sign in")
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center px-6 py-12">
      <div className="mb-4 flex items-center justify-between">
        <Link href="/" className="inline-flex items-center">
          <BrandLogo size={28} />
        </Link>
        <ThemeToggle />
      </div>

      <div className="border-border bg-card rounded-2xl border p-7 shadow-sm">
        <h1 className="text-foreground mb-5 text-lg font-semibold">Sign in</h1>

        <form onSubmit={(event) => void handleSubmit(event)} className="space-y-4">
          <div>
            <label htmlFor="sign-in-email" className="text-foreground block text-xs font-medium">
              Email
            </label>
            <input
              id="sign-in-email"
              type="email"
              required
              autoComplete="username"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="name@company.com"
              className="border-input bg-background text-foreground focus:border-primary mt-1.5 w-full rounded-xl border px-3.5 py-2.5 text-sm outline-none"
            />
          </div>

          <div>
            <label htmlFor="sign-in-password" className="text-foreground block text-xs font-medium">
              Password
            </label>
            <input
              id="sign-in-password"
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className="border-input bg-background text-foreground focus:border-primary mt-1.5 w-full rounded-xl border px-3.5 py-2.5 text-sm outline-none"
            />
          </div>

          <label className="text-muted-foreground flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={rememberMe}
              onChange={(event) => setRememberMe(event.target.checked)}
              className="accent-primary h-4 w-4 rounded"
            />
            Remember me
          </label>

          {error ? (
            <div className="border-destructive/30 bg-destructive/10 text-destructive rounded-xl border px-3.5 py-2.5 text-xs">
              {error}
            </div>
          ) : null}

          <button
            type="submit"
            disabled={submitting}
            className="bg-primary text-primary-foreground hover:bg-primary-hover inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium transition disabled:opacity-60"
          >
            {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            {submitting ? "Signing in..." : "Sign in"}
          </button>
        </form>
      </div>
    </main>
  )
}

export default function SignInPage() {
  return (
    <Suspense fallback={null}>
      <SignInForm />
    </Suspense>
  )
}
