import { Command } from "commander"
import consola from "consola"
import process from "node:process"

import { Config } from "./config"
import { run } from "./run"
import { SSHService, toNodeSshConfig } from "./utils"
import {
  AUTO_UPGRADES_CONF_PATH,
  buildAutoUpgradesConfig,
  buildFail2banJailConfig,
  buildSshHardeningConfig,
  buildSysctlConfig,
  DOCKER_DAEMON_JSON_PATH,
  FAIL2BAN_JAIL_PATH,
  mergeDockerDaemonConfig,
  shellSingleQuote,
  SSH_HARDENING_CONF_PATH,
  SYSCTL_CONF_PATH,
  validateSwapSize,
} from "./utils/setup"

function parseSshPortOption(value: string): number {
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(`Invalid SSH port: ${value}. Expected an integer between 1 and 65535.`)
  }
  return parsed
}

interface SetupCliOptions {
  sshPort?: number
  swap: string | false
  firewall: boolean
  fail2ban: boolean
  unattendedUpgrades: boolean
}

const program = new Command()
  .name("setup")
  .description("Provision a Debian/Ubuntu host for deployments (idempotent)")
  .option("--ssh-port <port>", "change SSH daemon port (1-65535)", parseSshPortOption)
  .option("--swap <size>", "swap file size (e.g. 512M, 2G, 4G)", validateSwapSize, "2G")
  .option("--no-swap", "skip swap file setup")
  .option("--no-firewall", "skip UFW firewall setup")
  .option("--no-fail2ban", "skip fail2ban setup")
  .option("--no-unattended-upgrades", "skip unattended-upgrades setup")
  .parse(process.argv)

async function writeRemoteFile(ssh: SSHService, remotePath: string, content: string): Promise<void> {
  const base64 = Buffer.from(content, "utf-8").toString("base64")
  await ssh.exec(`printf '%s' ${shellSingleQuote(base64)} | base64 -d > ${shellSingleQuote(remotePath)}`, [])
}

void run(async () => {
  const options = program.opts<SetupCliOptions>()
  const sshOptions = Config.deployment.ssh
  const ssh = new SSHService()

  await ssh.connect(toNodeSshConfig(sshOptions))

  try {
    // 2. Verify root privileges
    await ssh.exec(`if [ "$(id -u)" -ne 0 ]; then echo "ops:setup must be run as root" >&2; exit 1; fi`, [])

    // 3. Detect OS from /etc/os-release
    const osRelease = await ssh.exec(`. /etc/os-release && printf '%s\n%s\n' "$ID" "$VERSION_CODENAME"`, [])
    const [osIdRaw, codenameRaw] = (osRelease.stdout ?? "").trim().split(/\r?\n/)
    const osId = (osIdRaw ?? "").trim()
    const codename = (codenameRaw ?? "").trim()
    if (osId !== "debian" && osId !== "ubuntu") {
      throw new Error(`Unsupported OS "${osId || "unknown"}". ops:setup only supports Debian and Ubuntu.`)
    }
    if (!codename) {
      throw new Error(`Could not determine VERSION_CODENAME from /etc/os-release for ${osId}.`)
    }
    consola.info(`Detected OS: ${osId} (${codename})`)

    // 4. Detect current SSH listening port on the server
    const currentPortRes = await ssh.exec(`sshd -T 2>/dev/null | awk '/^port / {print $2; exit}'`, [])
    const currentPortParsed = Number.parseInt((currentPortRes.stdout ?? "").trim(), 10)
    const currentServerSshPort =
      Number.isInteger(currentPortParsed) && currentPortParsed >= 1 && currentPortParsed <= 65535
        ? currentPortParsed
        : 22
    const effectiveSshPort = options.sshPort ?? currentServerSshPort
    consola.info(`SSH port: current=${currentServerSshPort}, effective=${effectiveSshPort}`)

    // 5. Base required packages
    consola.info("Ensuring base packages (ca-certificates, rsync)...")
    await ssh.exec(`apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y ca-certificates rsync`, [])

    // 6. Docker & Docker Compose v2
    const dockerCheck = await ssh.exec(
      `if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then echo ok; else echo missing; fi`,
      [],
    )
    if ((dockerCheck.stdout ?? "").trim() !== "ok") {
      consola.info("Installing Docker Engine and Docker Compose plugin...")
      await ssh.exec(
        [
          `command -v curl >/dev/null 2>&1 || DEBIAN_FRONTEND=noninteractive apt-get install -y curl`,
          `install -m 0755 -d /etc/apt/keyrings`,
          `curl -fsSL ${shellSingleQuote(`https://download.docker.com/linux/${osId}/gpg`)} -o /etc/apt/keyrings/docker.asc`,
          `chmod a+r /etc/apt/keyrings/docker.asc`,
          `echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/${osId} ${codename} stable" > /etc/apt/sources.list.d/docker.list`,
          `apt-get update`,
          `DEBIAN_FRONTEND=noninteractive apt-get install -y docker-ce docker-ce-cli containerd.io docker-compose-plugin`,
          `systemctl enable --now docker`,
        ].join(" && "),
        [],
      )
    } else {
      consola.info("Docker Engine and Docker Compose plugin already installed")
    }

    const existingDaemonRes = await ssh.exec(
      `cat ${shellSingleQuote(DOCKER_DAEMON_JSON_PATH)} 2>/dev/null || echo '{}'`,
      [],
    )
    const { json: nextDaemonJson, changed: daemonChanged } = mergeDockerDaemonConfig(existingDaemonRes.stdout ?? "{}")
    if (daemonChanged) {
      consola.info(`Updating ${DOCKER_DAEMON_JSON_PATH} with log rotation settings...`)
      const tmpPath = `${DOCKER_DAEMON_JSON_PATH}.tmp`
      await ssh.exec(`mkdir -p /etc/docker`, [])
      await writeRemoteFile(ssh, tmpPath, nextDaemonJson)
      await ssh.exec(`mv ${shellSingleQuote(tmpPath)} ${shellSingleQuote(DOCKER_DAEMON_JSON_PATH)}`, [])
      await ssh.exec(`systemctl restart docker`, [])
    }

    await ssh.exec(`docker compose version`, [])

    // 7. Sysctl optimization
    consola.info(`Writing sysctl config to ${SYSCTL_CONF_PATH}...`)
    await writeRemoteFile(ssh, SYSCTL_CONF_PATH, buildSysctlConfig())
    await ssh.exec(`modprobe tcp_bbr 2>/dev/null || true`, [])
    await ssh.exec(`sysctl --system >/dev/null`, [])

    // 8. Swap
    let swapStatus = "skipped"
    if (options.swap !== false) {
      const swapSize = validateSwapSize(options.swap)
      const swapActiveRes = await ssh.exec(`swapon --show --noheadings`, [])
      const swapFileExistsRes = await ssh.exec(`test -e /swapfile && echo yes || echo no`, [])
      if (!(swapActiveRes.stdout ?? "").trim() && (swapFileExistsRes.stdout ?? "").trim() !== "yes") {
        consola.info(`Creating ${swapSize} swap file at /swapfile...`)
        const sizeMb = swapSize.endsWith("G")
          ? Number.parseInt(swapSize.slice(0, -1), 10) * 1024
          : Number.parseInt(swapSize.slice(0, -1), 10)
        await ssh.exec(
          `(fallocate -l ${shellSingleQuote(swapSize)} /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=${sizeMb}) && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile`,
          [],
        )
        await ssh.exec(`grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab`, [])
        swapStatus = `created (${swapSize})`
      } else {
        swapStatus = "already configured"
        consola.info("Swap already configured")
      }
    }

    // 9. Firewall (UFW) — before SSH restart so any new port is already allowed
    if (options.firewall) {
      consola.info("Configuring UFW firewall...")
      await ssh.exec(`command -v ufw >/dev/null 2>&1 || DEBIAN_FRONTEND=noninteractive apt-get install -y ufw`, [])
      await ssh.exec(`ufw default deny incoming`, [])
      await ssh.exec(`ufw default allow outgoing`, [])
      await ssh.exec(`ufw allow ${currentServerSshPort}/tcp`, [])
      if (effectiveSshPort !== currentServerSshPort) {
        await ssh.exec(`ufw allow ${effectiveSshPort}/tcp`, [])
      }
      await ssh.exec(`ufw allow 80/tcp`, [])
      await ssh.exec(`ufw allow 443/tcp`, [])
      await ssh.exec(`ufw --force enable`, [])
    }

    // 10. SSH hardening & optimization
    consola.info(`Writing SSH config drop-in to ${SSH_HARDENING_CONF_PATH}...`)
    await ssh.exec(`mkdir -p /etc/ssh/sshd_config.d`, [])
    await writeRemoteFile(ssh, SSH_HARDENING_CONF_PATH, buildSshHardeningConfig({ sshPort: options.sshPort }))
    try {
      await ssh.exec(`sshd -t`, [])
    } catch (err) {
      await ssh.exec(`rm -f ${shellSingleQuote(SSH_HARDENING_CONF_PATH)}`, []).catch(() => undefined)
      throw new Error(
        `sshd config validation failed; removed ${SSH_HARDENING_CONF_PATH}: ${err instanceof Error ? err.message : String(err)}`,
      )
    }
    await ssh.exec(
      `systemctl reload ssh || systemctl reload sshd || systemctl restart ssh || systemctl restart sshd`,
      [],
    )
    if (options.sshPort !== undefined && options.sshPort !== currentServerSshPort) {
      consola.warn(
        `SSH port changed from ${currentServerSshPort} to ${options.sshPort}. Update deployment.ssh.port in settings.yaml before running future commands.`,
      )
    }

    // 11. Fail2ban
    if (options.fail2ban) {
      consola.info("Installing and configuring fail2ban...")
      await ssh.exec(`DEBIAN_FRONTEND=noninteractive apt-get install -y fail2ban python3-systemd`, [])
      await ssh.exec(`mkdir -p /etc/fail2ban/jail.d`, [])
      await writeRemoteFile(ssh, FAIL2BAN_JAIL_PATH, buildFail2banJailConfig(effectiveSshPort))
      await ssh.exec(`systemctl enable --now fail2ban && systemctl restart fail2ban`, [])
    }

    // 12. Unattended security upgrades
    if (options.unattendedUpgrades) {
      consola.info("Installing and configuring unattended-upgrades...")
      await ssh.exec(`DEBIAN_FRONTEND=noninteractive apt-get install -y unattended-upgrades`, [])
      await writeRemoteFile(ssh, AUTO_UPGRADES_CONF_PATH, buildAutoUpgradesConfig())
    }

    // 13. Ensure appDir exists
    await ssh.exec(`mkdir -p ${shellSingleQuote(Config.deployment.appDir)}`, [])

    // 14. Summary
    consola.success(
      [
        `Server setup completed (${osId} ${codename})`,
        `  appDir: ${Config.deployment.appDir}`,
        `  sshPort: ${effectiveSshPort}`,
        `  swap: ${swapStatus}`,
        `  firewall: ${options.firewall ? "enabled (ufw)" : "skipped"}`,
        `  fail2ban: ${options.fail2ban ? "enabled" : "skipped"}`,
        `  unattendedUpgrades: ${options.unattendedUpgrades ? "enabled" : "skipped"}`,
      ].join("\n"),
    )
  } finally {
    ssh.dispose()
  }
})
