import bytes from "bytes"
import ms from "ms"
import { Config, NodeSSH, SSHExecOptions } from "node-ssh"
import os from "node:os"
import path from "node:path"
import process from "process"

export type SshAuthConfig = {
  host: string
  port: number
  user: string
  privateKeyPath?: string
  password?: string
}

export function resolvePrivateKeyPath(keyPath: string): string {
  if (keyPath.startsWith("~/")) {
    return path.join(os.homedir(), keyPath.slice(2))
  }
  return keyPath
}

export function toNodeSshConfig(ssh: SshAuthConfig): Config {
  return {
    host: ssh.host,
    port: ssh.port,
    username: ssh.user,
    ...(ssh.privateKeyPath
      ? { privateKeyPath: resolvePrivateKeyPath(ssh.privateKeyPath) }
      : { password: ssh.password }),
  }
}

export class SSHService extends NodeSSH {
  public static writeStepProgressToStdout(transferred: number, chunk: number, total: number) {
    process.stdout.write(`\r${chalk.blue("ℹ")} ${bytes(transferred)} of ${bytes(total)}`)
    if (transferred === total) {
      process.stdout.write("\n")
    }
  }

  public async connect(givenConfig: Config) {
    givenConfig.readyTimeout = ms("60s")
    const result = await super.connect(givenConfig)
    // Prevent unhandled 'error' events (e.g. ECONNRESET) when the remote host closes the socket on shutdown/dispose.
    this.connection?.on("error", () => undefined)
    return result
  }

  public async exec(command: string, parameters: string[], options?: Omit<SSHExecOptions, "stream">): Promise<any> {
    const result = await super.exec(String.raw`${command}`, parameters, {
      stream: "both", // Don't determine result as error if "stderr" exists

      ...options,
    })
    if (result.code !== 0) {
      throw new SSHExecError(result.stderr, result)
    }
    return result
  }
}

export function rsyncSshArgs(ssh: Pick<SshAuthConfig, "port" | "privateKeyPath">): string {
  const parts = [`ssh -p ${ssh.port}`]
  if (ssh.privateKeyPath) {
    parts.push(`-i '${resolvePrivateKeyPath(ssh.privateKeyPath)}'`)
  }
  const extra = process.env.DEVOPS_SSH_OPTS?.trim()
  if (extra) {
    parts.push(extra)
  }
  if (!extra || !/StrictHostKeyChecking/i.test(extra)) {
    parts.push("-o StrictHostKeyChecking=accept-new")
  }
  return parts.join(" ")
}

export function rsyncCommandPrefix(ssh: Pick<SshAuthConfig, "password" | "privateKeyPath">): string {
  if (ssh.privateKeyPath) {
    return "rsync"
  }
  return `sshpass -p '${ssh.password}' rsync`
}

export class SSHExecError extends Error {
  constructor(
    message: string,
    protected data: any,
  ) {
    super(message)
  }
}
