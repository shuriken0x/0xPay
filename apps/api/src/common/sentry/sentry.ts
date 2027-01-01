import * as Sentry from "@sentry/node"
import type { Settings } from "../../config/settings.loader"

export interface ApiSentryConfig {
  dsn: string
  environment: string
  release?: string
  tracesSampleRate: number
  sendDefaultPii: boolean
}

export interface ApiSentryContext {
  component: string
  traceId?: string
  userId?: string
  method?: string
  path?: string
  status?: number
  problemCode?: string
  queue?: string
  extras?: Record<string, unknown>
}

let initialized = false

/**
 * Resolves the runtime Sentry configuration for the API.
 * Strictly returns null outside production or when Sentry is disabled / missing a DSN.
 */
export function resolveApiSentryConfig(
  settings: Pick<Settings, "sentry">,
  env: NodeJS.ProcessEnv = process.env,
): ApiSentryConfig | null {
  if (env.NODE_ENV !== "production" || !settings.sentry?.enabled || !settings.sentry.apiDsn) {
    return null
  }

  return {
    dsn: settings.sentry.apiDsn,
    environment: settings.sentry.environment,
    release: settings.sentry.release ?? (env.SENTRY_RELEASE || undefined),
    tracesSampleRate: settings.sentry.tracesSampleRate,
    sendDefaultPii: settings.sentry.sendDefaultPii,
  }
}

export function initApiSentry(settings: Pick<Settings, "sentry">): boolean {
  if (initialized) {
    return true
  }

  const config = resolveApiSentryConfig(settings)
  if (!config) {
    return false
  }

  Sentry.init({
    dsn: config.dsn,
    environment: config.environment,
    release: config.release,
    tracesSampleRate: config.tracesSampleRate,
    ...(config.sendDefaultPii
      ? {}
      : {
          dataCollection: {
            userInfo: false,
            cookies: false,
            httpHeaders: false,
            httpBodies: [],
            urlQueryParams: false,
          },
        }),
  })
  initialized = true
  return true
}

export function isApiSentryEnabled(): boolean {
  return initialized
}

export function captureApiException(error: unknown, context?: ApiSentryContext): void {
  if (!initialized) {
    return
  }

  Sentry.withScope((scope) => {
    if (context) {
      scope.setTag("component", context.component)
      if (context.traceId) scope.setTag("traceId", context.traceId)
      if (context.method) scope.setTag("method", context.method)
      if (context.path) scope.setTag("path", context.path)
      if (context.status !== undefined) scope.setTag("status", String(context.status))
      if (context.problemCode) scope.setTag("problemCode", context.problemCode)
      if (context.queue) scope.setTag("queue", context.queue)
      if (context.userId) scope.setUser({ id: String(context.userId) })
      if (context.extras) scope.setExtras(context.extras)
    }
    Sentry.captureException(error)
  })
}

export async function flushApiSentry(timeoutMs = 2000): Promise<boolean> {
  if (!initialized) {
    return true
  }
  return Sentry.flush(timeoutMs)
}
