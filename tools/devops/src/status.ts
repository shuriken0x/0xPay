import consola from "consola"
import { Config } from "./config"
import { run } from "./run"
import { SSHService, toNodeSshConfig } from "./utils"

void run(async () => {
  const ssh = new SSHService()
  await ssh.connect(toNodeSshConfig(Config.deployment.ssh))

  try {
    const appDir = Config.deployment.appDir

    const tagResult = await ssh.exec(`cat .last-good-tag 2>/dev/null || true`, [], { cwd: appDir })
    const activeTag = String(tagResult.stdout ?? "").trim() || "(unknown)"

    const psResult = await ssh.exec(`docker compose ps`, [], { cwd: appDir })
    const hostResult = await ssh.exec(
      `printf '=== Disk ===\n'; df -h /; printf '\n=== Memory ===\n'; free -h; printf '\n=== Uptime ===\n'; uptime`,
      [],
    )

    consola.info(`Active release tag: ${activeTag}`)
    console.log("\n=== Compose services ===")
    console.log(String(psResult.stdout ?? "").trim())
    console.log("")
    console.log(String(hostResult.stdout ?? "").trim())
  } finally {
    ssh.dispose()
  }
})
