import type { SentrySettings } from "@share"
import { describe, expect, it } from "vitest"
import { buildWebSentryDockerArgs } from "./sentry-build"

const baseSentry: SentrySettings = {
  enabled: true,
  environment: "production",
  tracesSampleRate: 0.1,
  replaysOnErrorSampleRate: 1,
  replaysSessionSampleRate: 0,
  sendDefaultPii: false,
}

describe("buildWebSentryDockerArgs", () => {
  it("returns no args when sentry is undefined or disabled", () => {
    expect(buildWebSentryDockerArgs(undefined, "abc123")).toEqual({ args: [] })
    expect(
      buildWebSentryDockerArgs(
        {
          ...baseSentry,
          enabled: false,
          org: "my-org",
          webProject: "web",
          authToken: "sntrys_secret",
        },
        "abc123",
      ),
    ).toEqual({ args: [] })
  })

  it("returns no args when any required build credential is missing", () => {
    expect(buildWebSentryDockerArgs({ ...baseSentry, org: "my-org", webProject: "web" }, "abc123")).toEqual({
      args: [],
    })
    expect(
      buildWebSentryDockerArgs({ ...baseSentry, webProject: "web", authToken: "sntrys_secret" }, "abc123"),
    ).toEqual({ args: [] })
    expect(buildWebSentryDockerArgs({ ...baseSentry, org: "my-org", authToken: "sntrys_secret" }, "abc123")).toEqual({
      args: [],
    })
  })

  it("returns build args and BuildKit secret env when fully configured", () => {
    const result = buildWebSentryDockerArgs(
      {
        ...baseSentry,
        org: "my-org",
        webProject: "my-web",
        authToken: "sntrys_secret",
        url: "https://sentry.example.com",
      },
      "sha-deadbeef",
    )

    expect(result).toEqual({
      args: [
        "--build-arg",
        "SENTRY_UPLOAD_SOURCEMAPS=1",
        "--build-arg",
        "SENTRY_ORG=my-org",
        "--build-arg",
        "SENTRY_PROJECT=my-web",
        "--build-arg",
        "SENTRY_RELEASE=sha-deadbeef",
        "--build-arg",
        "SENTRY_URL=https://sentry.example.com",
        "--secret",
        "id=sentry_auth_token,env=SENTRY_AUTH_TOKEN",
      ],
      env: { SENTRY_AUTH_TOKEN: "sntrys_secret" },
    })
  })

  it("prefers explicit sentry.release and omits SENTRY_URL when unset", () => {
    const result = buildWebSentryDockerArgs(
      {
        ...baseSentry,
        release: "2026.12.29",
        org: "my-org",
        webProject: "my-web",
        authToken: "sntrys_secret",
      },
      "sha-deadbeef",
    )

    expect(result.args).toContain("SENTRY_RELEASE=2026.12.29")
    expect(result.args).not.toContain("SENTRY_URL=")
    expect(result.args).toEqual([
      "--build-arg",
      "SENTRY_UPLOAD_SOURCEMAPS=1",
      "--build-arg",
      "SENTRY_ORG=my-org",
      "--build-arg",
      "SENTRY_PROJECT=my-web",
      "--build-arg",
      "SENTRY_RELEASE=2026.12.29",
      "--secret",
      "id=sentry_auth_token,env=SENTRY_AUTH_TOKEN",
    ])
  })
})
