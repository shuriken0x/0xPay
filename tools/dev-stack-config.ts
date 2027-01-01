import yaml from "js-yaml"
import fs from "node:fs"
import path from "node:path"
import { z } from "zod"

const root = path.resolve(import.meta.dirname, "..")
const port = z.number().int().min(1).max(65535)
const schema = z.object({
  project: z.object({ name: z.string().regex(/^[a-z0-9][a-z0-9_-]*$/) }),
  postgres: z.object({ host: z.string(), port, db: z.string(), user: z.string(), password: z.string() }),
  redis: z.object({ host: z.string(), port, db: z.number().int().min(0) }),
  api: z.object({ user: z.string(), password: z.string(), sessionSecret: z.string(), jwtPrivateKey: z.string() }),
  ports: z.object({
    proxy: port,
    proxyHttps: port.optional(),
    web: port,
    api: port,
    postgres: port,
    redis: port,
    nginx: port,
  }),
  https: z.object({ hosts: z.array(z.string().min(1)).optional() }).optional(),
})

let settings: z.infer<typeof schema>
try {
  settings = schema.parse(
    yaml.load(
      fs.readFileSync(path.resolve(process.env.DEV_SETTINGS_FILE ?? path.join(root, "dev-settings.yaml")), "utf8"),
    ),
  )
} catch (error) {
  if (error instanceof z.ZodError) {
    console.error(
      `Invalid dev-settings.yaml: ${error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join(", ")}`,
    )
  } else {
    console.error(`Cannot read dev-settings.yaml: ${error instanceof Error ? error.message : String(error)}`)
  }
  process.exit(1)
}
const values = {
  DEV_PROJECT_NAME: settings.project.name,
  PROXY_PORT: settings.ports.proxy,
  WEB_PORT: settings.ports.web,
  POSTGRES_PORT: settings.ports.postgres,
  REDIS_PORT: settings.ports.redis,
  NGINX_PORT: settings.ports.nginx,
  POSTGRES_DB: settings.postgres.db,
  POSTGRES_USER: settings.postgres.user,
  POSTGRES_PASSWORD: settings.postgres.password,
  API_PORT: settings.ports.api,
  DEV_SESSION_COOKIE_NAME: `0x_${settings.project.name}_sid`,
  DEV_NEXT_DIST_DIR: `.next-dev/${settings.project.name}`,
  DEV_PROXY_URL: `http://localhost:${settings.ports.proxy}`,
  PROXY_HTTPS_PORT: settings.ports.proxyHttps ?? "",
  DEV_PROXY_HTTPS_URL: settings.ports.proxyHttps ? `https://localhost:${settings.ports.proxyHttps}` : "",
  DEV_HTTPS_HOSTS: (settings.https?.hosts ?? []).join(","),
}

const consistency: Array<[string, number, number]> = [
  ["postgres.port / ports.postgres", settings.postgres.port, settings.ports.postgres],
  ["redis.port / ports.redis", settings.redis.port, settings.ports.redis],
]
for (const [name, a, b] of consistency) {
  if (a !== b) {
    console.error(`dev-settings.yaml: ${name} must match (${a} != ${b})`)
    process.exit(1)
  }
}

const ports = Object.values(settings.ports).filter((value): value is number => value !== undefined)
if (new Set(ports).size !== ports.length) {
  console.error("dev-settings.yaml: ports must be unique")
  process.exit(1)
}

for (const [key, value] of Object.entries(values)) {
  process.stdout.write(`${key}=${String(value).replaceAll("%", "%%")}\n`)
}
