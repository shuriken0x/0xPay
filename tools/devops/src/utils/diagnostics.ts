import consola from "consola"
import { shellSingleQuote } from "./shell"
import type { SSHService } from "./ssh.service"

export type DeployFailureStage = "migrate" | "compose-up" | "healthcheck"

const MAX_HEALTH_OUTPUT_LENGTH = 200

interface DockerHealthLogEntry {
  ExitCode?: unknown
  Output?: unknown
}

interface DockerContainerState {
  Status?: unknown
  ExitCode?: unknown
  OOMKilled?: unknown
  Error?: unknown
  Health?: {
    Status?: unknown
    Log?: unknown
  } | null
}

function collapseSingleLine(value: string, maxLength: number): string {
  const collapsed = value.replaceAll(/\s+/g, " ").trim()
  if (collapsed.length <= maxLength) {
    return collapsed
  }
  return `${collapsed.slice(0, maxLength - 3)}...`
}

export function formatContainerStateSummary(service: string, rawStateJson: string): string {
  const trimmed = rawStateJson.trim()
  if (!trimmed) {
    return `${service}: unavailable`
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return `${service}: unavailable`
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return `${service}: unavailable`
  }

  const state = parsed as DockerContainerState
  const parts: string[] = []

  if (typeof state.Status === "string" && state.Status.length > 0) {
    parts.push(`status=${state.Status}`)
  }
  if (typeof state.ExitCode === "number") {
    parts.push(`exitCode=${state.ExitCode}`)
  }
  if (typeof state.OOMKilled === "boolean") {
    parts.push(`oomKilled=${state.OOMKilled}`)
  }
  if (typeof state.Error === "string" && state.Error.trim().length > 0) {
    parts.push(`error=${JSON.stringify(collapseSingleLine(state.Error, MAX_HEALTH_OUTPUT_LENGTH))}`)
  }

  if (state.Health && typeof state.Health === "object") {
    if (typeof state.Health.Status === "string" && state.Health.Status.length > 0) {
      parts.push(`health=${state.Health.Status}`)
    }
    if (Array.isArray(state.Health.Log) && state.Health.Log.length > 0) {
      const lastEntry = state.Health.Log[state.Health.Log.length - 1] as DockerHealthLogEntry | undefined
      if (lastEntry && typeof lastEntry === "object") {
        if (typeof lastEntry.ExitCode === "number") {
          parts.push(`lastHealthExit=${lastEntry.ExitCode}`)
        }
        if (typeof lastEntry.Output === "string") {
          const output = collapseSingleLine(lastEntry.Output, MAX_HEALTH_OUTPUT_LENGTH)
          if (output.length > 0) {
            parts.push(`lastHealth=${JSON.stringify(output)}`)
          }
        }
      }
    }
  }

  if (parts.length === 0) {
    return `${service}: unavailable`
  }

  return `${service}: ${parts.join(" ")}`
}

export async function printDeployFailureDiagnostics(
  ssh: SSHService,
  appDir: string,
  stage: DeployFailureStage,
  services: string[] = ["api", "web"],
): Promise<void> {
  consola.error(`=== Deploy failure diagnostics [stage: ${stage}] ===`)

  try {
    consola.error("--- docker compose ps -a ---")
    const psResult = await ssh.execCommand("docker compose ps -a", { cwd: appDir })
    if (psResult.stdout.trim()) {
      consola.error(psResult.stdout.trimEnd())
    }
    if (psResult.stderr.trim()) {
      consola.error(psResult.stderr.trimEnd())
    }
  } catch (err) {
    consola.error(`Failed to collect docker compose ps -a: ${err instanceof Error ? err.message : String(err)}`)
  }

  try {
    consola.error("--- container states ---")
    for (const service of services) {
      try {
        const idResult = await ssh.execCommand(`docker compose ps -a -q ${shellSingleQuote(service)}`, { cwd: appDir })
        const cid = idResult.stdout
          .split(/\r?\n/)
          .map((line) => line.trim())
          .find(Boolean)
        if (!cid) {
          consola.error(`${service}: container not found`)
          continue
        }
        const inspectResult = await ssh.execCommand(
          `docker inspect --format '{{json .State}}' ${shellSingleQuote(cid)}`,
          {
            cwd: appDir,
          },
        )
        consola.error(formatContainerStateSummary(service, inspectResult.stdout))
      } catch (err) {
        consola.error(`${service}: failed to inspect state (${err instanceof Error ? err.message : String(err)})`)
      }
    }
  } catch (err) {
    consola.error(`Failed to collect container states: ${err instanceof Error ? err.message : String(err)}`)
  }

  if (services.length > 0) {
    try {
      const quotedServices = services.map((service) => shellSingleQuote(service)).join(" ")
      consola.error("--- container logs (last 80 lines) ---")
      const logsResult = await ssh.execCommand(`docker compose logs --tail=80 --no-color ${quotedServices}`, {
        cwd: appDir,
      })
      if (logsResult.stdout.trim()) {
        consola.error(logsResult.stdout.trimEnd())
      }
      if (logsResult.stderr.trim()) {
        consola.error(logsResult.stderr.trimEnd())
      }
    } catch (err) {
      consola.error(`Failed to collect container logs: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
}
