import { describe, expect, it } from "vitest"
import type { Settings } from "../schema"
import { buildCompose, localProjectName, mediaVolumeName, type Compose } from "./compose"

function createBaseCompose(): Compose {
  return {
    services: {
      traefik: {
        image: "traefik:v3.8",
        ports: ["80:80"],
        command: ["--ping", "--entrypoints.web.forwardedHeaders.trustedIPs=173.245.48.0/20,103.21.244.0/22"],
        labels: [
          "traefik.enable=true",
          "traefik.http.middlewares.frontend-compress.compress.minresponsebodybytes=1024",
        ],
        networks: ["publicnet", "mainnet"],
      },
      api: {
        container_name: "api",
        labels: [
          "traefik.enable=true",
          "traefik.http.routers.api.service=api",
          "traefik.http.services.api.loadbalancer.server.port=8000",
        ],
        networks: ["publicnet", "mainnet"],
      },
      postgres: {
        image: "postgres:19.0-alpine",
        environment: { PGDATA: "/var/lib/postgresql/pgdata" },
        networks: ["mainnet"],
      },
      nginx: {
        image: "nginx:1.31.3-alpine",
        labels: [
          "traefik.enable=true",
          "traefik.http.routers.nginx.service=nginx",
          "traefik.http.services.nginx.loadbalancer.server.port=8888",
        ],
        networks: ["publicnet"],
      },
      metrics: {
        image: "nicolargo/glances:latest-full",
        labels: ["traefik.enable=true", "traefik.http.routers.metrics.service=metrics"],
        networks: ["publicnet"],
      },
    },
  }
}

function createConfig(overrides?: Partial<Settings>): Settings {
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
      jwtPrivateKey: "key",
      image: "registry.example.com/app/api",
    },
    web: {
      domain: "shop.example.com",
      image: "registry.example.com/app/web",
    },
    deployment: {
      projectName: "shop",
      appDir: "/srv/app",
      ssh: {
        host: "127.0.0.1",
        port: 22,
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
    ...overrides,
  }
}

describe("buildCompose", () => {
  it("builds production compose without mutating base", () => {
    const base = createBaseCompose()
    const baseSnapshot = structuredClone(base)
    const config = createConfig()

    const compose = buildCompose(base, config, { tag: "abc123", basicAuthUsers: "admin:$$2y$$05$$hash" })

    expect(base).toEqual(baseSnapshot)
    expect(compose.name).toBe("shop")
    expect(compose.services.api.image).toBe("registry.example.com/app/api:abc123")
    expect(compose.services.web.image).toBe("registry.example.com/app/web:abc123")
    expect(compose.services.web.read_only).toBe(true)
    expect(compose.services.web.tmpfs).toEqual(["/tmp", "/app/apps/web/.next/cache"])
    expect(compose.services.web.cap_drop).toEqual(["ALL"])
    expect(compose.services.web.security_opt).toEqual(["no-new-privileges:true"])
    expect(compose.services.web.depends_on).toEqual({
      api: { condition: "service_healthy" },
    })
    expect(compose.services.web.healthcheck).toEqual({
      test: ["CMD", "wget", "-q", "-O", "/dev/null", "http://127.0.0.1:3000/"],
      interval: "5s",
      timeout: "5s",
      retries: 12,
      start_period: "15s",
    })
    expect(compose.services.traefik.command).toContain(
      "--entrypoints.web.forwardedHeaders.trustedIPs=173.245.48.0/20,103.21.244.0/22",
    )
    expect(compose.services.web.labels).toContain("traefik.http.routers.web.rule=Host(`shop.example.com`)")

    for (const service of Object.values(compose.services)) {
      expect(service.environment?.TZ).toBe("Europe/Moscow")
      expect(service.logging).toEqual({
        driver: "json-file",
        options: {
          "max-size": "10m",
          "max-file": "5",
        },
      })
    }

    expect(compose.services.metrics).toBeDefined()
    expect(compose.services.metrics.labels).toContain("traefik.http.routers.metrics.middlewares=basic-auth-protection")
    expect(compose.services.traefik.labels).toContain(
      "traefik.http.middlewares.basic-auth-protection.basicauth.users=admin:$$2y$$05$$hash",
    )
  })

  it("removes metrics service and basic auth middleware when metrics are disabled", () => {
    const base = createBaseCompose()
    const config = createConfig()
    config.deployment.metrics.enabled = false

    const compose = buildCompose(base, config, { tag: "abc123", basicAuthUsers: "admin:$$hash" })

    expect(compose.services.metrics).toBeUndefined()
    expect(
      compose.services.traefik.labels?.some((label) =>
        label.startsWith("traefik.http.middlewares.basic-auth-protection."),
      ),
    ).toBe(false)
  })

  it("adds Sentry env vars to api and web when sentry is enabled", () => {
    const base = createBaseCompose()
    const config = createConfig({
      sentry: {
        enabled: true,
        environment: "staging",
        release: "rel-42",
        apiDsn: "https://api@sentry.example.com/1",
        webDsn: "https://web@sentry.example.com/2",
        tracesSampleRate: 0.25,
        replaysOnErrorSampleRate: 0.5,
        replaysSessionSampleRate: 0.1,
        sendDefaultPii: true,
      },
    })

    const compose = buildCompose(base, config, { tag: "abc123", basicAuthUsers: "admin:$$hash" })

    expect(compose.services.api.environment?.SENTRY_RELEASE).toBe("rel-42")
    expect(compose.services.web.environment).toMatchObject({
      PORT: 3000,
      SENTRY_ENABLED: "true",
      SENTRY_DSN: "https://web@sentry.example.com/2",
      SENTRY_ENVIRONMENT: "staging",
      SENTRY_RELEASE: "rel-42",
      SENTRY_TRACES_SAMPLE_RATE: "0.25",
      SENTRY_REPLAYS_ON_ERROR_SAMPLE_RATE: "0.5",
      SENTRY_REPLAYS_SESSION_SAMPLE_RATE: "0.1",
      SENTRY_SEND_DEFAULT_PII: "true",
    })
  })

  it("configures host networking and loopback Traefik URLs for tag 'local'", () => {
    const base = createBaseCompose()
    const baseSnapshot = structuredClone(base)
    const config = createConfig()

    const compose = buildCompose(base, config, { tag: "local", basicAuthUsers: "admin:$$hash" })

    expect(base).toEqual(baseSnapshot)
    expect(compose.name).toBeUndefined()
    expect(compose.services.traefik.ports).toBeUndefined()
    expect(compose.services.traefik.command).toContain(
      "--entrypoints.web.forwardedHeaders.trustedIPs=173.245.48.0/20,103.21.244.0/22,127.0.0.1/32,::1/128",
    )
    for (const service of Object.values(compose.services)) {
      expect(service.network_mode).toBe("host")
      expect(service.networks).toBeUndefined()
    }

    expect(compose.services.api.labels).toContain(
      "traefik.http.services.api.loadbalancer.server.url=http://127.0.0.1:8000",
    )
    expect(
      compose.services.api.labels?.some((l) => l.startsWith("traefik.http.services.api.loadbalancer.server.port=")),
    ).toBe(false)
    expect(compose.services.web.labels).toContain(
      "traefik.http.services.web.loadbalancer.server.url=http://127.0.0.1:3000",
    )
    expect(compose.services.nginx.labels).toContain(
      "traefik.http.services.nginx.loadbalancer.server.url=http://127.0.0.1:8888",
    )
    expect(compose.services.web.labels).toContain(
      "traefik.http.middlewares.frontend-compress.compress.minresponsebodybytes=1024",
    )
    expect(compose.services.web.labels?.some((l) => l.startsWith("traefik.docker.network="))).toBe(false)
  })

  it("escapes '$' as '$$' in postgres and Sentry env vars for docker compose interpolation", () => {
    const base = createBaseCompose()
    const config = createConfig({
      postgres: {
        host: "postgres",
        port: 5432,
        user: "0xpay",
        password: "0xpay'test$pass\"1!",
        db: "0xpay",
      },
    })

    const compose = buildCompose(base, config, { tag: "abc123", basicAuthUsers: "admin:$$hash" })

    expect(compose.services.postgres.environment?.POSTGRES_PASSWORD).toBe("0xpay'test$$pass\"1!")
  })

  it("derives mediaVolumeName and localProjectName from projectName", () => {
    expect(mediaVolumeName("shop")).toBe("shop_media")
    expect(localProjectName("shop")).toBe("shop-local")
  })
})
