import type { Settings } from "../schema"
import { FRONTEND_PORT } from "./services"

export type ComposeService = {
  image?: string
  container_name?: string
  environment?: Record<string, string | number>
  command?: string[] | string
  labels?: string[]
  ports?: string[]
  networks?: string[]
  restart?: string
  [key: string]: unknown
}

export type Compose = {
  services: Record<string, ComposeService>
  [key: string]: unknown
}

export type BuildComposeOptions = {
  tag: string
  /** htpasswd line for the basic auth middleware, `$` already escaped as `$$` for compose */
  basicAuthUsers: string
}

const BASIC_AUTH_MIDDLEWARE = "basic-auth-protection"
const PROTECTED_SERVICES = ["metrics"]

function escapeComposeValue(value: string): string {
  // Use a replacer function because "$$" in a replacement string emits a single "$".
  return value.replaceAll("$", () => "$$")
}

export function mediaVolumeName(projectName: string): string {
  return `${projectName}_media`
}

export function localProjectName(projectName: string): string {
  return `${projectName}-local`
}

/**
 * Completes the base compose project (deployment/docker-compose.yaml) from settings.yaml.
 * Pure: returns a new object, no I/O.
 */
export function buildCompose(base: Compose, config: Settings, { tag, basicAuthUsers }: BuildComposeOptions): Compose {
  const compose = structuredClone(base)
  const { services } = compose

  services.api.image = `${config.api.image}:${tag}`

  {
    const host = config.web.domain
    services.web = {
      image: `${config.web.image}:${tag}`,
      container_name: "web",
      read_only: true,
      tmpfs: ["/tmp", "/app/apps/web/.next/cache"],
      cap_drop: ["ALL"],
      security_opt: ["no-new-privileges:true"],
      environment: { PORT: FRONTEND_PORT },
      labels: [
        "traefik.enable=true",
        `traefik.http.routers.web.rule=Host(\`${host}\`)`,
        "traefik.http.routers.web.service=web",
        "traefik.http.routers.web.priority=5",
        "traefik.http.routers.web.middlewares=frontend-compress",
        `traefik.http.services.web.loadbalancer.server.port=${FRONTEND_PORT}`,
      ],
      networks: ["publicnet"],
      restart: "unless-stopped",
      healthcheck: {
        test: ["CMD", "wget", "-q", "-O", "/dev/null", `http://127.0.0.1:${FRONTEND_PORT}/`],
        interval: "5s",
        timeout: "5s",
        retries: 12,
        start_period: "15s",
      },
      depends_on: {
        api: {
          condition: "service_healthy",
        },
      },
    }
  }

  if (config.sentry?.enabled) {
    const release = escapeComposeValue(config.sentry.release ?? tag)
    services.api.environment = {
      ...services.api.environment,
      SENTRY_RELEASE: release,
    }
    if (config.sentry.webDsn) {
      services.web.environment = {
        ...services.web.environment,
        SENTRY_ENABLED: "true",
        SENTRY_DSN: escapeComposeValue(config.sentry.webDsn),
        SENTRY_ENVIRONMENT: escapeComposeValue(config.sentry.environment),
        SENTRY_RELEASE: release,
        SENTRY_TRACES_SAMPLE_RATE: String(config.sentry.tracesSampleRate),
        SENTRY_REPLAYS_ON_ERROR_SAMPLE_RATE: String(config.sentry.replaysOnErrorSampleRate),
        SENTRY_REPLAYS_SESSION_SAMPLE_RATE: String(config.sentry.replaysSessionSampleRate),
        SENTRY_SEND_DEFAULT_PII: String(config.sentry.sendDefaultPii),
      }
    }
  }

  if (tag === "local") {
    for (const name of ["api", "web", "nginx"]) {
      services[name]?.labels?.push(
        `traefik.docker.network=${localProjectName(config.deployment.projectName)}_publicnet`,
      )
    }

    for (const service of Object.values(services)) {
      delete service.networks
      service.network_mode = "host"
    }
    delete services.traefik.ports

    if (Array.isArray(services.traefik.command)) {
      services.traefik.command = services.traefik.command.map((arg) =>
        arg.startsWith("--entrypoints.web.forwardedHeaders.trustedIPs=") ? `${arg},127.0.0.1/32,::1/128` : arg,
      )
    }

    const frontendMiddlewareLabels = (services.traefik.labels ?? []).filter((label) =>
      label.startsWith("traefik.http.middlewares.frontend-compress."),
    )
    services.traefik.labels = (services.traefik.labels ?? []).filter((label) => label !== "traefik.enable=true")
    services.web.labels?.push(...frontendMiddlewareLabels)

    const apiLabels = services.api.labels ?? []
    services.api.labels = apiLabels
      .filter(
        (label) =>
          !label.startsWith("traefik.docker.network=") &&
          !label.startsWith("traefik.http.services.api.loadbalancer.server.port="),
      )
      .concat("traefik.http.services.api.loadbalancer.server.url=http://127.0.0.1:8000")

    const webLabels = services.web.labels ?? []
    services.web.labels = webLabels
      .filter(
        (label) =>
          !label.startsWith("traefik.docker.network=") &&
          !label.startsWith("traefik.http.services.web.loadbalancer.server.port="),
      )
      .concat("traefik.http.services.web.loadbalancer.server.url=http://127.0.0.1:3000")

    const nginxLabels = services.nginx.labels ?? []
    services.nginx.labels = nginxLabels
      .filter((label) => !label.startsWith("traefik.docker.network="))
      .filter((label) => !label.startsWith("traefik.http.services.nginx.loadbalancer.server.port="))
      .concat("traefik.http.services.nginx.loadbalancer.server.url=http://127.0.0.1:8888")
  }

  services.postgres.environment = {
    ...services.postgres.environment,
    POSTGRES_DB: escapeComposeValue(config.postgres.db),
    POSTGRES_PORT: config.postgres.port,
    POSTGRES_USER: escapeComposeValue(config.postgres.user),
    POSTGRES_PASSWORD: escapeComposeValue(config.postgres.password),
  }

  if (config.deployment.metrics.enabled) {
    services.traefik.labels = [
      ...(services.traefik.labels ?? []),
      `traefik.http.middlewares.${BASIC_AUTH_MIDDLEWARE}.basicauth.users=${basicAuthUsers}`,
    ]
  } else {
    delete services.metrics
  }

  for (const name of PROTECTED_SERVICES) {
    services[name]?.labels?.push(`traefik.http.routers.${name}.middlewares=${BASIC_AUTH_MIDDLEWARE}`)
  }

  if (tag !== "local") {
    compose.name = config.deployment.projectName
  }

  for (const service of Object.values(services)) {
    service.environment = { ...service.environment, TZ: "Europe/Moscow" }
    service.logging = service.logging ?? {
      driver: "json-file",
      options: {
        "max-size": "10m",
        "max-file": "5",
      },
    }
  }

  return compose
}
