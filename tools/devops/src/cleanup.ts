import { Command } from "commander"
import consola from "consola"
import process from "process"
import { Config } from "./config"
import { run } from "./run"
import { buildImageCleanupCommand, SSHService, toNodeSshConfig } from "./utils"

function parsePositiveInt(value: string): number {
  const parsed = Number.parseInt(value, 10)
  if (!Number.isInteger(parsed) || parsed < 1 || String(parsed) !== value.trim()) {
    throw new Error(`Expected a positive integer for --keep, received "${value}"`)
  }
  return parsed
}

const program = new Command()
  .option("--keep <count>", "number of newest unique tags to keep per repository", parsePositiveInt, 5)
  .parse(process.argv)

void run(async () => {
  const { spinner } = await import("zx")
  const { keep } = program.opts<{ keep: number }>()

  const ssh = new SSHService()
  await ssh.connect(toNodeSshConfig(Config.deployment.ssh))

  try {
    const command = buildImageCleanupCommand([Config.api.image, Config.web.image], keep)
    const result = await spinner(`Cleaning up old unused images (keeping newest ${keep} per repo)…`, async () => {
      return await ssh.exec(command, [], { cwd: Config.deployment.appDir })
    })
    consola.success(String(result.stdout ?? "").trim() || `image-cleanup: kept_limit=${keep}`)
  } finally {
    ssh.dispose()
  }
})
