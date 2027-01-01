import { Config } from "./config"
import { run } from "./run"
import { SSHService, toNodeSshConfig } from "./utils"
import { runHealthcheck } from "./utils/healthcheck"

void run(async () => {
  const ssh = new SSHService()
  await ssh.connect(toNodeSshConfig(Config.deployment.ssh))

  try {
    await runHealthcheck(ssh, Config)
  } finally {
    ssh.dispose()
  }
})
