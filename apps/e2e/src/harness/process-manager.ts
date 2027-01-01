import { spawn, type ChildProcess } from "node:child_process"

export interface ManagedServiceSpec {
  name: string
  command: string
  args: string[]
  cwd: string
  env: NodeJS.ProcessEnv
  healthUrl: string
  startupTimeoutMs?: number
  /** Custom health predicate. Defaults to `status >= 200 && status < 500`. */
  isHealthyStatus?: (status: number) => boolean
}

interface ManagedEntry {
  name: string
  child: ChildProcess
  tail: string[]
}

const MAX_TAIL_LINES = 40
const POLL_INTERVAL_MS = 250
const STOP_GRACE_MS = 5_000

/** Manages spawned child processes with rolling output capture, health checks, and clean shutdown. */
export class ProcessManager {
  private readonly entries: ManagedEntry[] = []
  private readonly exitHandler = () => {
    for (const entry of this.entries) {
      if (entry.child.exitCode === null && !entry.child.killed) {
        entry.child.kill("SIGTERM")
      }
    }
  }

  constructor() {
    process.once("exit", this.exitHandler)
  }

  async start(spec: ManagedServiceSpec): Promise<void> {
    const child = spawn(spec.command, spec.args, {
      cwd: spec.cwd,
      env: spec.env,
      stdio: ["ignore", "pipe", "pipe"],
    })

    const tail: string[] = []
    const appendChunk = (source: string, chunk: Buffer) => {
      const lines = chunk.toString("utf8").split(/\r?\n/)
      for (const line of lines) {
        if (!line) continue
        tail.push(`[${source}] ${line}`)
        if (tail.length > MAX_TAIL_LINES) tail.shift()
      }
    }

    child.stdout?.on("data", (chunk: Buffer) => appendChunk("stdout", chunk))
    child.stderr?.on("data", (chunk: Buffer) => appendChunk("stderr", chunk))

    const entry: ManagedEntry = { name: spec.name, child, tail }
    this.entries.push(entry)

    const timeoutMs = spec.startupTimeoutMs ?? 45_000
    const isHealthy = spec.isHealthyStatus ?? ((status: number) => status >= 200 && status < 500)
    const deadline = Date.now() + timeoutMs

    let earlyExitError: Error | null = null
    child.once("exit", (code, signal) => {
      earlyExitError = new Error(
        `Service "${spec.name}" exited before becoming healthy (code=${code}, signal=${signal}).\n${tail.join("\n")}`,
      )
    })

    while (Date.now() < deadline) {
      if (earlyExitError) throw earlyExitError
      try {
        const res = await fetch(spec.healthUrl, {
          redirect: "manual",
          signal: AbortSignal.timeout(2_000),
        })
        if (isHealthy(res.status)) return
      } catch {
        // Service not listening yet.
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS))
    }

    throw new Error(
      `Service "${spec.name}" failed healthcheck at ${spec.healthUrl} within ${timeoutMs}ms.\n${tail.join("\n")}`,
    )
  }

  async stopAll(): Promise<void> {
    process.removeListener("exit", this.exitHandler)
    const running = [...this.entries].reverse()
    this.entries.length = 0

    await Promise.all(
      running.map(
        (entry) =>
          new Promise<void>((resolve) => {
            if (entry.child.exitCode !== null) {
              resolve()
              return
            }

            let settled = false
            const done = () => {
              if (settled) return
              settled = true
              clearTimeout(timer)
              resolve()
            }

            entry.child.once("exit", done)
            entry.child.kill("SIGTERM")

            const timer = setTimeout(() => {
              if (entry.child.exitCode === null) {
                entry.child.kill("SIGKILL")
              }
              done()
            }, STOP_GRACE_MS)
          }),
      ),
    )
  }
}
