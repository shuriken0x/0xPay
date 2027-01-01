import { Command } from "commander"
import process from "process"
import { Config } from "./config"
import { run } from "./run"
import { shellSingleQuote, SSHService, toNodeSshConfig } from "./utils"

const program = new Command()
  .argument("[services...]", "compose services to inspect (all when omitted)")
  .option("-n, --tail <lines>", "number of lines to show from the end", "100")
  .option("-f, --follow", "follow log output", false)
  .option("--since <duration>", "show logs since timestamp or relative duration (e.g. 30m, 2h)")
  .option("-t, --timestamps", "show timestamps", false)
  .parse(process.argv)

void run(async () => {
  const options = program.opts<{
    tail: string
    follow: boolean
    since?: string
    timestamps: boolean
  }>()

  const args = ["docker", "compose", "logs", "--tail", shellSingleQuote(options.tail)]
  if (options.follow) {
    args.push("-f")
  }
  if (options.since) {
    args.push("--since", shellSingleQuote(options.since))
  }
  if (options.timestamps) {
    args.push("-t")
  }
  for (const service of program.args) {
    args.push(shellSingleQuote(service))
  }

  const command = args.join(" ")
  const ssh = new SSHService()
  await ssh.connect(toNodeSshConfig(Config.deployment.ssh))

  let interrupted = false
  const handleSigint = () => {
    interrupted = true
    ssh.dispose()
    process.exit(0)
  }

  if (options.follow) {
    process.on("SIGINT", handleSigint)
  }

  try {
    await ssh.exec(command, [], {
      cwd: Config.deployment.appDir,
      onStdout: (chunk: Buffer) => {
        process.stdout.write(chunk)
      },
      onStderr: (chunk: Buffer) => {
        process.stderr.write(chunk)
      },
    })
  } catch (error) {
    if (!interrupted) {
      throw error
    }
  } finally {
    if (options.follow) {
      process.off("SIGINT", handleSigint)
    }
    ssh.dispose()
  }
})
