export const SSH_HARDENING_CONF_PATH = "/etc/ssh/sshd_config.d/99-app-hardening.conf"
export const SYSCTL_CONF_PATH = "/etc/sysctl.d/99-app.conf"
export const FAIL2BAN_JAIL_PATH = "/etc/fail2ban/jail.d/99-app-sshd.local"
export const AUTO_UPGRADES_CONF_PATH = "/etc/apt/apt.conf.d/20auto-upgrades"
export const DOCKER_DAEMON_JSON_PATH = "/etc/docker/daemon.json"

function assertValidPort(port: number): number {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid SSH port: ${port}. Expected an integer between 1 and 65535.`)
  }
  return port
}

export function buildSshHardeningConfig(opts?: { sshPort?: number }): string {
  const lines: string[] = []
  if (opts?.sshPort !== undefined) {
    lines.push(`Port ${assertValidPort(opts.sshPort)}`)
  }
  lines.push(
    "MaxAuthTries 3",
    "LoginGraceTime 30",
    "X11Forwarding no",
    "AllowAgentForwarding no",
    "UseDNS no",
    "ClientAliveInterval 60",
    "ClientAliveCountMax 3",
  )
  return `${lines.join("\n")}\n`
}

export function buildSysctlConfig(): string {
  return (
    [
      "vm.overcommit_memory = 1",
      "vm.swappiness = 10",
      "net.core.somaxconn = 4096",
      "net.core.default_qdisc = fq",
      "net.ipv4.tcp_congestion_control = bbr",
      "net.ipv4.tcp_keepalive_time = 60",
      "net.ipv4.tcp_keepalive_intvl = 10",
      "net.ipv4.tcp_keepalive_probes = 6",
    ].join("\n") + "\n"
  )
}

export function buildFail2banJailConfig(sshPort: number): string {
  const port = assertValidPort(sshPort)
  return (
    [
      "[sshd]",
      "enabled = true",
      `port = ${port}`,
      "backend = systemd",
      "maxretry = 5",
      "findtime = 10m",
      "bantime = 1h",
    ].join("\n") + "\n"
  )
}

export function buildAutoUpgradesConfig(): string {
  return ['APT::Periodic::Update-Package-Lists "1";', 'APT::Periodic::Unattended-Upgrade "1";'].join("\n") + "\n"
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function mergeDockerDaemonConfig(existingRaw: string): { json: string; changed: boolean } {
  const trimmed = existingRaw.trim()
  let parsed: unknown
  try {
    parsed = trimmed ? JSON.parse(trimmed) : {}
  } catch (err) {
    throw new Error(`Invalid JSON in ${DOCKER_DAEMON_JSON_PATH}: ${err instanceof Error ? err.message : String(err)}`)
  }

  if (!isPlainObject(parsed)) {
    throw new Error(`Expected ${DOCKER_DAEMON_JSON_PATH} to contain a JSON object`)
  }

  const next: Record<string, unknown> = { ...parsed }
  if (next["log-driver"] === undefined) {
    next["log-driver"] = "json-file"
  }

  const existingLogOpts = next["log-opts"]
  if (existingLogOpts !== undefined && !isPlainObject(existingLogOpts)) {
    throw new Error(`Expected "log-opts" in ${DOCKER_DAEMON_JSON_PATH} to be a JSON object`)
  }

  next["log-opts"] = {
    ...(existingLogOpts ?? {}),
    "max-size": "10m",
    "max-file": "5",
  }

  const changed = JSON.stringify(parsed) !== JSON.stringify(next)
  return {
    json: `${JSON.stringify(next, null, 2)}\n`,
    changed,
  }
}

export function validateSwapSize(size: string): string {
  const trimmed = size.trim()
  if (!/^[1-9]\d*[MG]$/i.test(trimmed)) {
    throw new Error(`Invalid swap size: "${size}". Expected a positive integer followed by M or G (e.g. 512M, 2G).`)
  }
  return trimmed.toUpperCase()
}

export { shellSingleQuote } from "./shell"
