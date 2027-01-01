import { map, retry } from "async"
import consola from "consola"
import { groupBy } from "lodash-es"
import ms from "ms"
import type { Settings } from "../schema"
import { appServices, FRONTEND_PORT } from "./services"
import { shellSingleQuote } from "./shell"
import type { SSHService } from "./ssh.service"

export async function runHealthcheck(
  ssh: SSHService,
  config: Settings,
  opts?: { retries?: number; intervalMs?: number },
): Promise<void> {
  const { spinner } = await import("zx")
  const appDir = config.deployment.appDir
  const retries = opts?.retries ?? 15
  const intervalMs = opts?.intervalMs ?? ms("2s")

  const exec = async (command: string) => {
    return ssh.exec(command, [], {
      cwd: appDir,
    })
  }

  const checks: {
    name: string
    fn: () => Promise<void>
  }[] = [
    {
      name: "traefik",
      fn: async () => {
        await exec(`docker compose exec -T traefik sh -c "wget -q -O /dev/null http://127.0.0.1:8080/ping || exit 1"`)
      },
    },
    {
      name: "postgres",
      fn: async () => {
        await exec(
          `docker compose exec -T postgres pg_isready -U ${shellSingleQuote(config.postgres.user)} -d ${shellSingleQuote(config.postgres.db)}`,
        )
      },
    },
    {
      name: "redis",
      fn: async () => {
        const result = await exec("docker compose exec -T redis redis-cli PING")
        if (!result.stdout?.includes("PONG")) {
          throw new Error(`Unexpected redis response: ${result.stdout}`)
        }
      },
    },
    {
      name: "nginx",
      fn: async () => {
        await exec(`docker compose exec -T nginx wget -q -O /dev/null http://127.0.0.1:8888/healthz`)
      },
    },
    {
      name: "api",
      fn: async () => {
        await exec(`docker compose exec -T api wget -q -O /dev/null http://127.0.0.1:8000/health`)
      },
    },
    ...appServices(config)
      .filter((service) => service.name !== "api")
      .map(({ name }) => ({
        name,
        fn: async () => {
          await exec(
            `docker compose exec -T ${shellSingleQuote(name)} wget -q -O /dev/null http://127.0.0.1:${FRONTEND_PORT}/`,
          )
        },
      })),
  ]

  async function check({ name, fn }: { name: string; fn: () => Promise<void> }) {
    const start = Date.now()
    try {
      await retry({ times: retries, interval: intervalMs }, fn)
      return { name, ok: true, elapsedMs: Date.now() - start }
    } catch (error: unknown) {
      return {
        name,
        ok: false,
        elapsedMs: Date.now() - start,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }

  const results = await spinner(`Waiting for ${checks.length} services to become ready...`, async () => {
    return await map(checks, check)
  })

  const { true: healthy = [], false: failed = [] } = groupBy(results, "ok")

  console.table(
    results.map((r) => ({
      service: r.name,
      status: r.ok ? "✅ ready" : "❌ failed",
      elapsed: `${(r.elapsedMs / 1000).toFixed(1)}s`,
      error: r.error ? r.error.replace(/\s+/g, " ").trim() : "",
    })),
  )

  if (failed.length > 0) {
    failed.forEach((f) => consola.error(`${f.name}: ${f.error}`))
    throw new Error(`Unhealthy services: ${failed.map((f) => f.name).join(", ")}`)
  }

  consola.success(`All ${healthy.length} services healthy`)
}
