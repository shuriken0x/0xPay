import type { SentrySettings } from "@share"

export type WebSentryDockerArgs = {
  args: string[]
  env?: Record<string, string>
}

/**
 * Builds Docker BuildKit flags and process environment for optional `apps/web` Sentry source map uploads.
 * Returns empty args and no env override when Sentry is disabled or build credentials are incomplete.
 */
export function buildWebSentryDockerArgs(sentry: SentrySettings | undefined, tag: string): WebSentryDockerArgs {
  if (!sentry?.enabled || !sentry.authToken || !sentry.org || !sentry.webProject) {
    return { args: [] }
  }

  const release = sentry.release ?? tag
  const args = [
    "--build-arg",
    "SENTRY_UPLOAD_SOURCEMAPS=1",
    "--build-arg",
    `SENTRY_ORG=${sentry.org}`,
    "--build-arg",
    `SENTRY_PROJECT=${sentry.webProject}`,
    "--build-arg",
    `SENTRY_RELEASE=${release}`,
  ]

  if (sentry.url) {
    args.push("--build-arg", `SENTRY_URL=${sentry.url}`)
  }

  args.push("--secret", "id=sentry_auth_token,env=SENTRY_AUTH_TOKEN")

  return {
    args,
    env: { SENTRY_AUTH_TOKEN: sentry.authToken },
  }
}
