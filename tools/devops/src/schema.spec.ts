import { describe, expect, it } from "vitest"
import { settingsSchema } from "./schema"

function validSettings() {
  return {
    postgres: {
      host: "postgres",
      port: 5432,
      user: "0xpay",
      password: "secret",
      db: "0xpay",
    },
    redis: {
      host: "redis",
      port: 6379,
      db: 0,
    },
    api: {
      user: "admin@example.com",
      password: "Password123!",
      sessionSecret: "a".repeat(64),
      masterSeed: "b".repeat(64),
      jwtPrivateKey: "-----BEGIN PRIVATE KEY-----\nkey\n-----END PRIVATE KEY-----",
      image: "registry.example.com/team/app/api",
    },
    web: {
      domain: "example.com",
      image: "registry.example.com/team/app/web",
    },
    deployment: {
      projectName: "demo",
      appDir: "/srv/app",
      ssh: {
        host: "127.0.0.1",
        user: "root",
        privateKeyPath: "/tmp/id_ed25519",
      },
      basicAuth: {
        user: "admin",
        password: "basic-password",
      },
      restic: {
        local: "/tmp/restic",
        password: "restic-password",
      },
      metrics: {
        enabled: true,
      },
    },
  }
}

describe("settingsSchema", () => {
  it("parses valid settings and applies default ssh port 22", () => {
    const parsed = settingsSchema.parse(validSettings())
    expect(parsed.api.image).toBe("registry.example.com/team/app/api")
    expect(parsed.deployment.ssh.port).toBe(22)
    expect(parsed.sentry).toBeUndefined()
  })

  it("accepts image names with a registry port but without a tag", () => {
    const input = validSettings()
    input.api.image = "10.0.2.2:15000/app/api"
    const parsed = settingsSchema.parse(input)
    expect(parsed.api.image).toBe("10.0.2.2:15000/app/api")
  })

  it("rejects image names that include a tag", () => {
    const input = validSettings()
    input.api.image = "registry.example.com/team/app/api:latest"
    const result = settingsSchema.safeParse(input)
    expect(result.success).toBe(false)
  })

  it("rejects ssh config without privateKeyPath or password", () => {
    const input = validSettings()
    delete (input.deployment.ssh as { privateKeyPath?: string }).privateKeyPath
    const result = settingsSchema.safeParse(input)
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.issues.some((i) => i.message.includes("privateKeyPath or deployment.ssh.password"))).toBe(
        true,
      )
    }
  })

  it("accepts valid deployment.projectName values and rejects missing or invalid ones", () => {
    for (const projectName of ["app", "my-shop_1"]) {
      const input = validSettings()
      input.deployment.projectName = projectName
      expect(settingsSchema.parse(input).deployment.projectName).toBe(projectName)
    }

    const missing = validSettings()
    delete (missing.deployment as { projectName?: string }).projectName
    expect(settingsSchema.safeParse(missing).success).toBe(false)

    for (const projectName of ["MyApp", "-bad", "has space"]) {
      const input = validSettings()
      input.deployment.projectName = projectName
      expect(settingsSchema.safeParse(input).success).toBe(false)
    }
  })

  it("accepts valid web.domain hostnames and rejects URLs with protocol, port, or path", () => {
    for (const domain of ["example.com", "sub.example.com", "localhost"]) {
      const input = validSettings()
      input.web.domain = domain
      expect(settingsSchema.parse(input).web.domain).toBe(domain)
    }

    for (const domain of ["https://example.com", "example.com:8080", "example.com/path"]) {
      const input = validSettings()
      input.web.domain = domain
      expect(settingsSchema.safeParse(input).success).toBe(false)
    }
  })

  it("parses optional sentry block with defaults", () => {
    const input = {
      ...validSettings(),
      sentry: {
        enabled: true,
        apiDsn: "https://key@sentry.example.com/1",
        webDsn: "https://key@sentry.example.com/2",
      },
    }
    const parsed = settingsSchema.parse(input)
    expect(parsed.sentry).toMatchObject({
      enabled: true,
      environment: "production",
      apiDsn: "https://key@sentry.example.com/1",
      webDsn: "https://key@sentry.example.com/2",
      tracesSampleRate: 0.1,
      replaysOnErrorSampleRate: 1,
      replaysSessionSampleRate: 0,
      sendDefaultPii: false,
    })
  })

  it("rejects missing or non-64-hex api.masterSeed values", () => {
    for (const badSeed of ["short", "z".repeat(64), "a".repeat(63), "a".repeat(65)]) {
      const input = validSettings()
      input.api.masterSeed = badSeed
      expect(settingsSchema.safeParse(input).success).toBe(false)
    }
  })
})
