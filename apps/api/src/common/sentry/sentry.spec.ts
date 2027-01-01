import { describe, expect, it } from "vitest"
import { resolveApiSentryConfig } from "./sentry"

const validSentrySettings = {
  enabled: true,
  environment: "production",
  apiDsn: "https://public@example.ingest.sentry.io/123",
  tracesSampleRate: 0.25,
  replaysOnErrorSampleRate: 1,
  replaysSessionSampleRate: 0,
  sendDefaultPii: false,
}

describe("resolveApiSentryConfig", () => {
  it("returns null in development even when enabled with apiDsn", () => {
    expect(resolveApiSentryConfig({ sentry: validSentrySettings }, { NODE_ENV: "development" })).toBeNull()
  })

  it("returns null in test even when enabled with apiDsn", () => {
    expect(resolveApiSentryConfig({ sentry: validSentrySettings }, { NODE_ENV: "test" })).toBeNull()
  })

  it("returns null in production when sentry is omitted or disabled", () => {
    expect(resolveApiSentryConfig({ sentry: undefined }, { NODE_ENV: "production" })).toBeNull()
    expect(
      resolveApiSentryConfig({ sentry: { ...validSentrySettings, enabled: false } }, { NODE_ENV: "production" }),
    ).toBeNull()
  })

  it("returns null in production when apiDsn is missing", () => {
    expect(
      resolveApiSentryConfig({ sentry: { ...validSentrySettings, apiDsn: undefined } }, { NODE_ENV: "production" }),
    ).toBeNull()
  })

  it("returns resolved config in production and falls back release to SENTRY_RELEASE", () => {
    expect(
      resolveApiSentryConfig({ sentry: validSentrySettings }, { NODE_ENV: "production", SENTRY_RELEASE: "v1.2.3" }),
    ).toEqual({
      dsn: "https://public@example.ingest.sentry.io/123",
      environment: "production",
      release: "v1.2.3",
      tracesSampleRate: 0.25,
      sendDefaultPii: false,
    })

    expect(
      resolveApiSentryConfig(
        { sentry: { ...validSentrySettings, release: "explicit-rel" } },
        { NODE_ENV: "production", SENTRY_RELEASE: "v1.2.3" },
      ),
    ).toMatchObject({ release: "explicit-rel" })
  })
})
