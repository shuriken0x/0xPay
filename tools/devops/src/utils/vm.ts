import consola from "consola"
import yaml from "js-yaml"
import { execFile, spawn, type ChildProcess } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { RESTIC_IMAGE } from "./constants"
import { repoRoot } from "./paths"
import { SSHExecError, SSHService } from "./ssh.service"

const execFileAsync = promisify(execFile)

export const DEFAULT_DEBIAN_IMAGE_URL =
  "https://cloud.debian.org/images/cloud/bookworm/latest/debian-12-genericcloud-amd64.qcow2"
export const DEFAULT_CACHE_DIR = process.env.DEVOPS_VM_CACHE_DIR || path.join(os.homedir(), ".cache", "devops-vm")
export const DEFAULT_VM_USER = "root"
export const DEFAULT_VM_PASSWORD = "devops-test-password"
export const TEST_PG_PASSWORD = "0xpay'test$pass\"1!"
export const TEST_RESTIC_PASSWORD = "restic'test$pass\"1!"
export const DEFAULT_SSH_PORT = 12222
export const DEFAULT_HTTP_PORT = 18080
export const DEFAULT_REGISTRY_PORT = 15000
export const REGISTRY_CONTAINER_NAME = "devops-test-registry"

interface ComposeShape {
  services?: Record<string, { image?: unknown }>
}

export function getInfraImages(): string[] {
  const composePath = path.join(repoRoot, "deployment", "docker-compose.yaml")
  const compose = yaml.load(fs.readFileSync(composePath, "utf-8")) as ComposeShape | null
  const images = new Set<string>()

  for (const [name, service] of Object.entries(compose?.services ?? {})) {
    if (name === "metrics") continue
    if (typeof service?.image === "string" && service.image.trim().length > 0) {
      images.add(service.image.trim())
    }
  }

  images.add(RESTIC_IMAGE)
  return [...images]
}

export async function checkHostPrerequisites(): Promise<void> {
  const requiredCommands = [
    "qemu-system-x86_64",
    "qemu-img",
    "xorriso",
    "docker",
    "sshpass",
    "ssh-keygen",
    "rsync",
    "htpasswd",
    "curl",
  ]
  const missing: string[] = []

  for (const cmd of requiredCommands) {
    try {
      await execFileAsync("sh", ["-c", `command -v ${cmd}`])
    } catch {
      missing.push(`command '${cmd}'`)
    }
  }

  try {
    fs.accessSync("/dev/kvm", fs.constants.R_OK | fs.constants.W_OK)
  } catch {
    missing.push("/dev/kvm (read/write access required for KVM acceleration)")
  }

  if (missing.length > 0) {
    throw new Error(`Missing host prerequisites for devops VM tests:\n- ${missing.join("\n- ")}`)
  }
}

export async function createCloudInitIso(
  isoPath: string,
  opts: { rootPassword: string; registryPort: number; hostname?: string },
): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "devops-cloud-init-"))
  try {
    const hostname = opts.hostname ?? "devops-test-vm"
    const metaData = `instance-id: ${hostname}\nlocal-hostname: ${hostname}\n`

    const daemonJson = JSON.stringify({
      "insecure-registries": [`10.0.2.2:${opts.registryPort}`],
    })

    const userData = `#cloud-config
ssh_pwauth: true
disable_root: false
chpasswd:
  expire: false
  list:
    - root:${opts.rootPassword}
write_files:
  - path: /etc/ssh/sshd_config.d/99-devops-test.conf
    permissions: "0644"
    content: |
      PermitRootLogin yes
      PasswordAuthentication yes
  - path: /etc/docker/daemon.json
    permissions: "0644"
    content: |
      ${daemonJson}
runcmd:
  - systemctl restart ssh || systemctl restart sshd
  - apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y ca-certificates curl gnupg rsync
  - install -m 0755 -d /etc/apt/keyrings
  - curl -fsSL https://download.docker.com/linux/debian/gpg | gpg --dearmor --yes -o /etc/apt/keyrings/docker.gpg
  - chmod a+r /etc/apt/keyrings/docker.gpg
  - echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/debian bookworm stable" > /etc/apt/sources.list.d/docker.list
  - apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y docker-ce docker-ce-cli containerd.io docker-compose-plugin
  - systemctl enable --now docker && systemctl restart docker
`

    const metaDataPath = path.join(tmpDir, "meta-data")
    const userDataPath = path.join(tmpDir, "user-data")
    fs.writeFileSync(metaDataPath, metaData, "utf-8")
    fs.writeFileSync(userDataPath, userData, "utf-8")

    await execFileAsync("xorriso", [
      "-as",
      "genisoimage",
      "-output",
      isoPath,
      "-volid",
      "cidata",
      "-joliet",
      "-rock",
      userDataPath,
      metaDataPath,
    ])
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

export async function waitForSsh(opts: {
  host: string
  port: number
  username: string
  password: string
  timeoutMs: number
}): Promise<void> {
  const deadline = Date.now() + opts.timeoutMs
  let lastError: unknown

  while (Date.now() < deadline) {
    const ssh = new SSHService()
    try {
      await ssh.connect({
        host: opts.host,
        port: opts.port,
        username: opts.username,
        password: opts.password,
      })
      await ssh.exec("true", [])
      ssh.dispose()
      return
    } catch (err) {
      lastError = err
      ssh.dispose()
    }
    await new Promise((resolve) => setTimeout(resolve, 1500))
  }

  throw new Error(
    `Timed out waiting for SSH on ${opts.host}:${opts.port} after ${opts.timeoutMs}ms: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
  )
}

export async function waitForHttpOk(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  let lastError: unknown

  while (Date.now() < deadline) {
    try {
      const res = await fetch(url)
      if (res.ok) {
        return
      }
      lastError = new Error(`HTTP ${res.status} ${res.statusText}`)
    } catch (err) {
      lastError = err
    }
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }

  throw new Error(
    `Timed out waiting for HTTP 2xx from ${url} after ${timeoutMs}ms: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
  )
}

export interface VmProcessHandle {
  child: ChildProcess
  waitForExit: (timeoutMs: number) => Promise<void>
  stop: () => Promise<void>
}

export function startVmProcess(opts: {
  diskPath: string
  seedIsoPath?: string
  sshPort: number
  httpPort?: number
  memoryMb: number
  cpus: number
  serialLogPath: string
}): VmProcessHandle {
  const hostfwd = opts.httpPort
    ? `hostfwd=tcp:127.0.0.1:${opts.sshPort}-:22,hostfwd=tcp:127.0.0.1:${opts.httpPort}-:80`
    : `hostfwd=tcp:127.0.0.1:${opts.sshPort}-:22`

  const args = [
    "-enable-kvm",
    "-cpu",
    "host",
    "-smp",
    String(opts.cpus),
    "-m",
    String(opts.memoryMb),
    "-display",
    "none",
    "-serial",
    `file:${opts.serialLogPath}`,
    "-drive",
    `file=${opts.diskPath},if=virtio,format=qcow2`,
  ]

  if (opts.seedIsoPath) {
    args.push("-cdrom", opts.seedIsoPath)
  }

  args.push("-netdev", `user,id=net0,${hostfwd}`, "-device", "virtio-net-pci,netdev=net0")

  const child = spawn("qemu-system-x86_64", args, {
    stdio: ["ignore", "pipe", "pipe"],
  })

  let exited = false
  const exitPromise = new Promise<void>((resolve) => {
    child.once("exit", () => {
      exited = true
      resolve()
    })
    child.once("error", () => {
      exited = true
      resolve()
    })
  })

  const waitForExit = async (timeoutMs: number): Promise<void> => {
    if (exited) return
    let timer: NodeJS.Timeout | undefined
    try {
      await Promise.race([
        exitPromise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`QEMU did not exit within ${timeoutMs}ms`)), timeoutMs)
        }),
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  const stop = async (): Promise<void> => {
    if (exited) return
    child.kill("SIGTERM")
    try {
      await waitForExit(10_000)
    } catch {
      if (!exited) {
        child.kill("SIGKILL")
        await waitForExit(5_000).catch(() => undefined)
      }
    }
  }

  return { child, waitForExit, stop }
}

export async function ensureBaseImage(opts: {
  cacheDir: string
  rebuildBase: boolean
  registryPort: number
  sshPort: number
  memoryMb: number
  cpus: number
  rootPassword: string
}): Promise<string> {
  fs.mkdirSync(opts.cacheDir, { recursive: true })

  const cloudImagePath = path.join(opts.cacheDir, "debian-12-genericcloud-amd64.qcow2")
  const baseImagePath = path.join(opts.cacheDir, "base.qcow2")
  const tempBaseImagePath = path.join(opts.cacheDir, "base.tmp.qcow2")
  const seedIsoPath = path.join(opts.cacheDir, "seed-prepare.iso")
  const serialLogPath = path.join(opts.cacheDir, "prepare-serial.log")

  if (!fs.existsSync(cloudImagePath)) {
    const partPath = `${cloudImagePath}.part`
    consola.info(`Downloading Debian 12 cloud image to ${cloudImagePath}...`)
    await execFileAsync("curl", ["-fSL", "-o", partPath, DEFAULT_DEBIAN_IMAGE_URL], {
      maxBuffer: 10 * 1024 * 1024,
    })
    fs.renameSync(partPath, cloudImagePath)
  }

  if (fs.existsSync(baseImagePath) && !opts.rebuildBase) {
    return baseImagePath
  }

  consola.info("Preparing reusable base VM image with Docker and infra images...")
  fs.rmSync(tempBaseImagePath, { force: true })
  fs.rmSync(seedIsoPath, { force: true })
  fs.copyFileSync(cloudImagePath, tempBaseImagePath)
  await execFileAsync("qemu-img", ["resize", tempBaseImagePath, "20G"])

  await createCloudInitIso(seedIsoPath, {
    rootPassword: opts.rootPassword,
    registryPort: opts.registryPort,
    hostname: "devops-base-vm",
  })

  const vm = startVmProcess({
    diskPath: tempBaseImagePath,
    seedIsoPath,
    sshPort: opts.sshPort,
    memoryMb: opts.memoryMb,
    cpus: opts.cpus,
    serialLogPath,
  })

  let succeeded = false
  try {
    await waitForSsh({
      host: "127.0.0.1",
      port: opts.sshPort,
      username: DEFAULT_VM_USER,
      password: opts.rootPassword,
      timeoutMs: 180_000,
    })

    const ssh = new SSHService()
    await ssh.connect({
      host: "127.0.0.1",
      port: opts.sshPort,
      username: DEFAULT_VM_USER,
      password: opts.rootPassword,
    })

    try {
      consola.info("Waiting for cloud-init to finish inside base VM...")
      const cloudInitResult = await ssh.execCommand("cloud-init status --wait")
      if (cloudInitResult.stdout.trim()) {
        consola.info(cloudInitResult.stdout.trim())
      }
      if (cloudInitResult.code !== 0 && cloudInitResult.code !== 2) {
        throw new Error(`cloud-init failed with exit code ${cloudInitResult.code}: ${cloudInitResult.stderr}`)
      }

      await ssh.exec("docker compose version", [])

      const infraImages = getInfraImages()
      for (const image of infraImages) {
        consola.info(`Pre-pulling ${image} inside base VM...`)
        await ssh.exec(`docker pull ${image}`, [])
      }

      consola.info("Cleaning up and powering off base VM...")
      try {
        await ssh.exec("apt-get clean && sync && poweroff", [])
      } catch (err) {
        if (!(err instanceof SSHExecError)) {
          // Expected SSH disconnect during poweroff
        }
      }
    } finally {
      ssh.dispose()
    }

    await vm.waitForExit(60_000)
    fs.renameSync(tempBaseImagePath, baseImagePath)
    succeeded = true
    consola.success(`Base VM image ready at ${baseImagePath}`)
    return baseImagePath
  } finally {
    await vm.stop().catch(() => undefined)
    fs.rmSync(seedIsoPath, { force: true })
    if (!succeeded) {
      fs.rmSync(tempBaseImagePath, { force: true })
    }
  }
}

export async function startLocalRegistry(opts: {
  cacheDir: string
  port: number
}): Promise<{ stop: () => Promise<void> }> {
  await execFileAsync("docker", ["rm", "-f", REGISTRY_CONTAINER_NAME]).catch(() => undefined)

  const registryDir = path.join(opts.cacheDir, "registry")
  fs.mkdirSync(registryDir, { recursive: true })

  await execFileAsync("docker", [
    "run",
    "-d",
    "--rm",
    "--name",
    REGISTRY_CONTAINER_NAME,
    "-p",
    `127.0.0.1:${opts.port}:5000`,
    "-v",
    `${registryDir}:/var/lib/registry`,
    "registry:2",
  ])

  await waitForHttpOk(`http://127.0.0.1:${opts.port}/v2/`, 30_000)

  return {
    stop: async () => {
      await execFileAsync("docker", ["rm", "-f", REGISTRY_CONTAINER_NAME]).catch(() => undefined)
    },
  }
}

export interface ResolvedLocalImage {
  name: string
  created: string
  createdMs: number
}

export async function resolveLocalImage(candidates: string[]): Promise<ResolvedLocalImage | undefined> {
  let newest: ResolvedLocalImage | undefined

  for (const candidate of candidates) {
    try {
      const { stdout } = await execFileAsync("docker", ["image", "inspect", "--format", "{{.Created}}", candidate])
      const created = stdout.trim()
      const createdMs = Date.parse(created)
      const entry: ResolvedLocalImage = {
        name: candidate,
        created,
        createdMs: Number.isFinite(createdMs) ? createdMs : 0,
      }
      if (!newest || entry.createdMs > newest.createdMs) {
        newest = entry
      }
    } catch {
      // try next candidate
    }
  }

  return newest
}

async function runDockerStreaming(args: string[]): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn("docker", args, {
      cwd: repoRoot,
      stdio: "inherit",
    })
    child.once("error", reject)
    child.once("exit", (code) => {
      if (code === 0) resolve()
      else reject(new Error(`docker ${args.join(" ")} exited with code ${code}`))
    })
  })
}

export async function pushHostImagesToRegistry(opts: {
  apiImage?: string
  webImage?: string
  build: boolean
  registryPort: number
  tag: string
}): Promise<{ apiRepo: string; webRepo: string }> {
  const apiRepo = `10.0.2.2:${opts.registryPort}/app/api`
  const webRepo = `10.0.2.2:${opts.registryPort}/app/web`
  const apiPushTarget = `127.0.0.1:${opts.registryPort}/app/api:${opts.tag}`
  const webPushTarget = `127.0.0.1:${opts.registryPort}/app/web:${opts.tag}`

  if (opts.build) {
    consola.info(`Building api image -> ${apiPushTarget}`)
    await runDockerStreaming([
      "image",
      "build",
      "--network",
      "host",
      "-t",
      apiPushTarget,
      "-f",
      "apps/api/Dockerfile",
      "./",
    ])
    consola.info(`Building web image -> ${webPushTarget}`)
    await runDockerStreaming([
      "image",
      "build",
      "--network",
      "host",
      "-t",
      webPushTarget,
      "-f",
      "apps/web/Dockerfile",
      "./",
    ])
  } else {
    const apiCandidates = opts.apiImage ? [opts.apiImage] : ["app-api:local", "api:latest"]
    const webCandidates = opts.webImage ? [opts.webImage] : ["app-web:local", "web:latest"]

    const resolvedApi = await resolveLocalImage(apiCandidates)
    if (!resolvedApi) {
      throw new Error(
        `Could not find local api image (checked: ${apiCandidates.join(", ")}). Pass --build or --api-image <image>.`,
      )
    }

    const resolvedWeb = await resolveLocalImage(webCandidates)
    if (!resolvedWeb) {
      throw new Error(
        `Could not find local web image (checked: ${webCandidates.join(", ")}). Pass --build or --web-image <image>.`,
      )
    }

    consola.info(`Using local api image ${resolvedApi.name} (created ${resolvedApi.created})`)
    consola.info(`Using local web image ${resolvedWeb.name} (created ${resolvedWeb.created})`)
    consola.info(`Tagging ${resolvedApi.name} -> ${apiPushTarget}`)
    await execFileAsync("docker", ["image", "tag", resolvedApi.name, apiPushTarget])
    consola.info(`Tagging ${resolvedWeb.name} -> ${webPushTarget}`)
    await execFileAsync("docker", ["image", "tag", resolvedWeb.name, webPushTarget])
  }

  consola.info(`Pushing ${apiPushTarget}...`)
  await runDockerStreaming(["image", "push", apiPushTarget])
  consola.info(`Pushing ${webPushTarget}...`)
  await runDockerStreaming(["image", "push", webPushTarget])

  return { apiRepo, webRepo }
}

export async function ensureGuestRegistryConfig(ssh: SSHService, registryPort: number): Promise<void> {
  const entry = `10.0.2.2:${registryPort}`
  const existing = await ssh.execCommand("cat /etc/docker/daemon.json 2>/dev/null || echo '{}'")
  let config: { "insecure-registries"?: string[]; [key: string]: unknown } = {}
  try {
    config = JSON.parse(existing.stdout.trim() || "{}") as {
      "insecure-registries"?: string[]
      [key: string]: unknown
    }
  } catch {
    config = {}
  }

  const registries = Array.isArray(config["insecure-registries"]) ? [...config["insecure-registries"]] : []
  if (registries.includes(entry)) {
    return
  }

  registries.push(entry)
  config["insecure-registries"] = registries
  const nextJson = JSON.stringify(config, null, 2)
  const escaped = nextJson.replaceAll("'", "'\\''")
  await ssh.exec(
    `mkdir -p /etc/docker && printf '%s\n' '${escaped}' > /etc/docker/daemon.json && systemctl restart docker`,
    [],
  )
}

export function generateTestSettings(opts: {
  sshPort: number
  httpPort: number
  privateKeyPath: string
  apiRepo: string
  webRepo: string
  resticLocalDir: string
  projectName: string
  appDir: string
}): string {
  const sessionSecret = crypto.randomBytes(32).toString("hex")
  const masterSeed = crypto.randomBytes(32).toString("hex")
  const jwtPrivateKey = crypto
    .generateKeyPairSync("rsa", { modulusLength: 2048 })
    .privateKey.export({ type: "pkcs8", format: "pem" })
    .toString()

  const settings = {
    postgres: {
      host: "postgres",
      port: 5432,
      user: "0xpay",
      password: TEST_PG_PASSWORD,
      db: "0xpay",
    },
    redis: {
      host: "redis",
      port: 6379,
      db: 0,
    },
    api: {
      user: "admin@example.com",
      password: "TestAdmin123!",
      sessionSecret,
      masterSeed,
      jwtPrivateKey,
      image: opts.apiRepo,
    },
    web: {
      domain: "localhost",
      image: opts.webRepo,
    },
    sentry: {
      enabled: false,
      environment: "production",
      authToken: "sntrys_fake_secret_token_must_be_stripped",
      org: "test-org",
      webProject: "test-web",
      url: "https://sentry.example.com",
    },
    deployment: {
      projectName: opts.projectName,
      appDir: opts.appDir,
      ssh: {
        host: "127.0.0.1",
        port: opts.sshPort,
        user: DEFAULT_VM_USER,
        privateKeyPath: opts.privateKeyPath,
      },
      basicAuth: {
        user: "admin",
        password: "test-basic-password",
      },
      restic: {
        local: opts.resticLocalDir,
        password: TEST_RESTIC_PASSWORD,
      },
      metrics: {
        enabled: false,
      },
    },
  }

  return yaml.dump(settings, { lineWidth: 120 })
}
