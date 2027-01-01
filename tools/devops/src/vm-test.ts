import { Command } from "commander"
import consola from "consola"
import yaml from "js-yaml"
import { execFile, spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import process from "node:process"
import { promisify } from "node:util"
import { mediaVolumeName } from "./utils/compose"
import { repoRoot } from "./utils/paths"
import { SSH_HARDENING_CONF_PATH } from "./utils/setup"
import { shellSingleQuote } from "./utils/shell"
import { SSHService } from "./utils/ssh.service"
import {
  checkHostPrerequisites,
  DEFAULT_CACHE_DIR,
  DEFAULT_HTTP_PORT,
  DEFAULT_REGISTRY_PORT,
  DEFAULT_SSH_PORT,
  DEFAULT_VM_PASSWORD,
  DEFAULT_VM_USER,
  ensureBaseImage,
  ensureGuestRegistryConfig,
  generateTestSettings,
  pushHostImagesToRegistry,
  startLocalRegistry,
  startVmProcess,
  TEST_PG_PASSWORD,
  waitForHttpOk,
  waitForSsh,
  type VmProcessHandle,
} from "./utils/vm"

const execFileAsync = promisify(execFile)

const TEST_PG_USER = "0xpay"
const TEST_PG_DB = "0xpay"
const TEST_ADMIN_EMAIL = "admin@example.com"

function parseIntOption(value: string): number {
  const parsed = Number.parseInt(value, 10)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Invalid numeric option value: ${value}`)
  }
  return parsed
}

interface CliOptions {
  prepareOnly: boolean
  rebuildBase: boolean
  build: boolean
  apiImage?: string
  webImage?: string
  sshPort: number
  httpPort: number
  registryPort: number
  memory: number
  cpus: number
  skipBackup: boolean
  keep: boolean
}

const program = new Command()
  .name("vm-test")
  .description("Run @app/devops E2E tests against an ephemeral QEMU/KVM Debian 12 VM")
  .option("--prepare-only", "prepare/cache the base VM image and exit", false)
  .option("--rebuild-base", "force rebuilding the cached base VM image", false)
  .option("--build", "build api and web Docker images before pushing to the local registry", false)
  .option("--api-image <image>", "existing local api image to tag and push")
  .option("--web-image <image>", "existing local web image to tag and push")
  .option("--ssh-port <port>", "host port forwarded to VM SSH (:22)", parseIntOption, DEFAULT_SSH_PORT)
  .option("--http-port <port>", "host port forwarded to VM HTTP (:80)", parseIntOption, DEFAULT_HTTP_PORT)
  .option(
    "--registry-port <port>",
    "host port for the temporary local Docker registry",
    parseIntOption,
    DEFAULT_REGISTRY_PORT,
  )
  .option("--memory <mb>", "VM RAM in MiB", parseIntOption, 2048)
  .option("--cpus <count>", "VM vCPU count", parseIntOption, 2)
  .option("--skip-backup", "skip dump/prune/restore verification", false)
  .option("--keep", "keep the VM running after checks pass until Ctrl+C", false)
  .parse(process.argv)

interface ScriptResult {
  code: number
  stdout: string
  stderr: string
}

async function runDevopsScriptRaw(
  scriptName: string,
  settingsFile: string,
  extraArgs: string[] = [],
  opts?: { imageTag?: string },
): Promise<ScriptResult> {
  const args = ["--filter", "@app/devops", "run", scriptName, ...extraArgs]
  consola.info(`Running: pnpm ${args.join(" ")}`)

  return await new Promise<ScriptResult>((resolve, reject) => {
    const child = spawn("pnpm", args, {
      cwd: repoRoot,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        SETTINGS: settingsFile,
        IMAGE_TAG: opts?.imageTag ?? "vmtest",
        DEVOPS_SSH_OPTS: "-o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null",
      },
    })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf-8")
      stdout += text
      process.stdout.write(text)
    })
    child.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf-8")
      stderr += text
      process.stderr.write(text)
    })
    child.once("error", reject)
    child.once("exit", (code) => {
      resolve({ code: code ?? 1, stdout, stderr })
    })
  })
}

async function runDevopsScript(
  scriptName: string,
  settingsFile: string,
  extraArgs: string[] = [],
  opts?: { imageTag?: string },
): Promise<{ stdout: string; stderr: string }> {
  const res = await runDevopsScriptRaw(scriptName, settingsFile, extraArgs, opts)
  if (res.code !== 0) {
    throw new Error(`@app/devops script '${scriptName}' exited with code ${res.code}`)
  }
  return { stdout: res.stdout, stderr: res.stderr }
}

async function withGuestSsh<T>(sshPort: number, fn: (ssh: SSHService) => Promise<T>): Promise<T> {
  const ssh = new SSHService()
  await ssh.connect({
    host: "127.0.0.1",
    port: sshPort,
    username: DEFAULT_VM_USER,
    password: DEFAULT_VM_PASSWORD,
  })
  try {
    return await fn(ssh)
  } finally {
    ssh.dispose()
  }
}

async function execPsql(ssh: SSHService, appDir: string, sql: string): Promise<string> {
  const res = await ssh.exec(
    `docker compose exec -T -e PGPASSWORD=${shellSingleQuote(TEST_PG_PASSWORD)} postgres psql -U ${shellSingleQuote(TEST_PG_USER)} -d ${shellSingleQuote(TEST_PG_DB)} -tAc ${shellSingleQuote(sql)}`,
    [],
    { cwd: appDir },
  )
  return (res.stdout ?? "").trim()
}

function signHs256Jwt(payload: Record<string, unknown>, secret: string): string {
  const headerB64 = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url")
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString("base64url")
  const signingInput = `${headerB64}.${payloadB64}`
  const signature = crypto.createHmac("sha256", secret).update(signingInput).digest("base64url")
  return `${signingInput}.${signature}`
}

async function printGuestDiagnostics(sshPort: number, appDir: string): Promise<void> {
  try {
    await withGuestSsh(sshPort, async (ssh) => {
      const ps = await ssh.execCommand("docker compose ps", { cwd: appDir })
      consola.info(`Guest docker compose ps:\n${ps.stdout || ps.stderr}`)
      const logs = await ssh.execCommand("docker compose logs --tail=80 api web", { cwd: appDir })
      consola.info(`Guest docker compose logs (api, web):\n${logs.stdout || logs.stderr}`)
    })
  } catch (diagErr) {
    consola.info(`Failed to collect guest diagnostics: ${diagErr instanceof Error ? diagErr.message : String(diagErr)}`)
  }
}

async function getMediaVolumeMountpoint(ssh: SSHService, mediaVolume: string): Promise<string> {
  const res = await ssh.exec(`docker volume inspect -f '{{ .Mountpoint }}' ${mediaVolume}`, [])
  const mountpoint = (res.stdout ?? "").trim()
  if (!mountpoint) {
    throw new Error(`Could not resolve mountpoint for Docker volume '${mediaVolume}'`)
  }
  return mountpoint
}

async function assertMediaPermissionsAndWrite(ssh: SSHService, appDir: string, mediaVolume: string): Promise<void> {
  const mediaRoot = await getMediaVolumeMountpoint(ssh, mediaVolume)
  const mediaStat = await ssh.exec(`stat -c '%u:%g %a' '${mediaRoot}'`, [])
  if (mediaStat.stdout?.trim() !== "1000:1000 755") {
    throw new Error(
      `Unexpected ${mediaVolume} ownership/mode: '${mediaStat.stdout?.trim()}' (expected '1000:1000 755')`,
    )
  }
  await ssh.exec(`docker compose exec -T api sh -c "touch /app/media/.write-check && rm /app/media/.write-check"`, [], {
    cwd: appDir,
  })
}

async function assertHttpStatus(url: string, expectedStatus: number, expectedBody?: string): Promise<void> {
  const res = await fetch(url)
  if (res.status !== expectedStatus) {
    throw new Error(`Expected HTTP ${expectedStatus} from ${url}, got ${res.status}`)
  }
  if (expectedBody !== undefined) {
    const body = await res.text()
    if (body !== expectedBody) {
      throw new Error(`Unexpected body from ${url}: expected '${expectedBody}', got '${body}'`)
    }
  }
}

async function main(): Promise<void> {
  const opts = program.opts<CliOptions>()
  const cacheDir = DEFAULT_CACHE_DIR

  await checkHostPrerequisites()

  const baseImagePath = await ensureBaseImage({
    cacheDir,
    rebuildBase: opts.rebuildBase,
    registryPort: opts.registryPort,
    sshPort: opts.sshPort,
    memoryMb: opts.memory,
    cpus: opts.cpus,
    rootPassword: DEFAULT_VM_PASSWORD,
  })

  if (opts.prepareOnly) {
    consola.success(`Base VM image prepared at ${baseImagePath}`)
    return
  }

  const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "devops-vm-test-"))
  let vm: VmProcessHandle | undefined
  let registry: { stop: () => Promise<void> } | undefined
  let cleaningUp = false

  const cleanup = async () => {
    if (cleaningUp) return
    cleaningUp = true
    if (vm) {
      await vm.stop().catch(() => undefined)
      vm = undefined
    }
    if (registry) {
      await registry.stop().catch(() => undefined)
      registry = undefined
    }
    fs.rmSync(workdir, { recursive: true, force: true })
  }

  const onSignal = (signal: NodeJS.Signals) => {
    consola.info(`Received ${signal}, cleaning up...`)
    void cleanup().finally(() => process.exit(130))
  }

  process.once("SIGINT", onSignal)
  process.once("SIGTERM", onSignal)

  try {
    const privateKeyPath = path.join(workdir, "id_ed25519")
    await execFileAsync("ssh-keygen", ["-t", "ed25519", "-N", "", "-f", privateKeyPath])
    const publicKey = fs.readFileSync(`${privateKeyPath}.pub`, "utf-8").trim()

    consola.info(`Starting local Docker registry on 127.0.0.1:${opts.registryPort}...`)
    registry = await startLocalRegistry({ cacheDir, port: opts.registryPort })

    const { apiRepo, webRepo } = await pushHostImagesToRegistry({
      apiImage: opts.apiImage,
      webImage: opts.webImage,
      build: opts.build,
      registryPort: opts.registryPort,
      tag: "vmtest",
    })

    const overlayPath = path.join(workdir, "overlay.qcow2")
    const serialLogPath = path.join(workdir, "serial.log")
    await execFileAsync("qemu-img", ["create", "-f", "qcow2", "-b", baseImagePath, "-F", "qcow2", overlayPath])

    consola.info(
      `Booting ephemeral VM (SSH 127.0.0.1:${opts.sshPort} -> :22, HTTP 127.0.0.1:${opts.httpPort} -> :80)...`,
    )
    vm = startVmProcess({
      diskPath: overlayPath,
      sshPort: opts.sshPort,
      httpPort: opts.httpPort,
      memoryMb: opts.memory,
      cpus: opts.cpus,
      serialLogPath,
    })

    await waitForSsh({
      host: "127.0.0.1",
      port: opts.sshPort,
      username: DEFAULT_VM_USER,
      password: DEFAULT_VM_PASSWORD,
      timeoutMs: 90_000,
    })

    await withGuestSsh(opts.sshPort, async (ssh) => {
      await ensureGuestRegistryConfig(ssh, opts.registryPort)
      const escapedKey = publicKey.replaceAll("'", "'\\''")
      await ssh.exec(
        `mkdir -p /root/.ssh && chmod 700 /root/.ssh && printf '%s\n' '${escapedKey}' >> /root/.ssh/authorized_keys && chmod 600 /root/.ssh/authorized_keys`,
        [],
      )
    })

    const projectName = "vmtest"
    const mediaVolume = mediaVolumeName(projectName)
    const appDir = "/srv/vmtest"
    const resticLocalDir = path.join(workdir, "restic-local")
    fs.mkdirSync(resticLocalDir, { recursive: true })
    const settingsFile = path.join(workdir, "settings.yaml")
    const settingsYaml = generateTestSettings({
      sshPort: opts.sshPort,
      httpPort: opts.httpPort,
      privateKeyPath,
      apiRepo,
      webRepo,
      resticLocalDir,
      projectName,
      appDir,
    })
    fs.writeFileSync(settingsFile, settingsYaml, "utf-8")

    await runDevopsScript("setup", settingsFile, ["--swap", "256M"])
    await withGuestSsh(opts.sshPort, async (ssh) => {
      await ssh.exec(`sshd -t`, [])
      const sshDropIn = await ssh.exec(`cat ${SSH_HARDENING_CONF_PATH}`, [])
      if ((sshDropIn.stdout ?? "").includes("PasswordAuthentication")) {
        throw new Error("Expected SSH hardening drop-in not to contain PasswordAuthentication")
      }

      const overcommit = await ssh.exec(`sysctl -n vm.overcommit_memory`, [])
      if ((overcommit.stdout ?? "").trim() !== "1") {
        throw new Error(`Expected vm.overcommit_memory=1, got '${(overcommit.stdout ?? "").trim()}'`)
      }

      const swapShow = await ssh.exec(`swapon --show --noheadings`, [])
      if (!(swapShow.stdout ?? "").trim()) {
        throw new Error("Expected active swap after ops:setup")
      }

      const ufwStatus = await ssh.exec(`ufw status`, [])
      const ufwText = ufwStatus.stdout ?? ""
      if (!ufwText.includes("Status: active") || !ufwText.includes("80/tcp") || !ufwText.includes("22/tcp")) {
        throw new Error(`Unexpected ufw status output:\n${ufwText}`)
      }

      const fail2banActive = await ssh.exec(`systemctl is-active fail2ban`, [])
      if ((fail2banActive.stdout ?? "").trim() !== "active") {
        throw new Error(`Expected fail2ban to be active, got '${(fail2banActive.stdout ?? "").trim()}'`)
      }

      const daemonJsonRaw = await ssh.exec(`cat /etc/docker/daemon.json`, [])
      const daemonJson = JSON.parse(daemonJsonRaw.stdout ?? "{}") as Record<string, unknown>
      if (!Array.isArray(daemonJson["insecure-registries"])) {
        throw new Error("Expected /etc/docker/daemon.json to preserve insecure-registries")
      }
      if (daemonJson["log-driver"] !== "json-file") {
        throw new Error(`Expected log-driver 'json-file', got '${String(daemonJson["log-driver"])}'`)
      }
      consola.success("ops:setup verification checks passed")
    })

    // Run a second time to verify idempotency
    await runDevopsScript("setup", settingsFile, ["--swap", "256M"])
    consola.success("ops:setup idempotency check passed")

    await runDevopsScript("deploy", settingsFile)
    try {
      await runDevopsScript("healthcheck", settingsFile)

      consola.info(`Checking host HTTP access via http://localhost:${opts.httpPort}...`)
      await waitForHttpOk(`http://localhost:${opts.httpPort}/health`, 30_000)
      await waitForHttpOk(`http://localhost:${opts.httpPort}/`, 30_000)
      consola.success("Host HTTP checks passed")
    } catch (err) {
      await printGuestDiagnostics(opts.sshPort, appDir)
      throw err
    }

    await withGuestSsh(opts.sshPort, async (ssh) => {
      const settingsCheck = await ssh.exec(
        `grep -E '^deployment:|authToken|sntrys_fake_secret_token_must_be_stripped|webProject' ${appDir}/settings.yaml || true`,
        [],
      )
      if (settingsCheck.stdout?.trim()) {
        throw new Error(
          `Expected 'deployment:' and Sentry build secrets to be stripped from ${appDir}/settings.yaml, found:\n${settingsCheck.stdout.trim()}`,
        )
      }
      consola.success("Sanitized settings.yaml check passed (deployment block and Sentry build secrets stripped)")

      const sourceMapsCheck = await ssh.exec(
        `docker compose exec -T web find /app/apps/web/.next/static -name '*.map'`,
        [],
        { cwd: appDir },
      )
      if (sourceMapsCheck.stdout?.trim()) {
        throw new Error(`Expected zero .map files in production web image, found:\n${sourceMapsCheck.stdout.trim()}`)
      }
      consola.success("Production web image source-map check passed (zero .map files)")

      const logConfig = await ssh.exec(
        `docker inspect api --format '{{.HostConfig.LogConfig.Type}} {{index .HostConfig.LogConfig.Config "max-size"}} {{index .HostConfig.LogConfig.Config "max-file"}}'`,
        [],
      )
      if (logConfig.stdout?.trim() !== "json-file 10m 5") {
        throw new Error(`Unexpected api log config: '${logConfig.stdout?.trim()}' (expected 'json-file 10m 5')`)
      }
      consola.success("Docker log rotation check passed (json-file 10m 5)")

      for (const serviceName of ["api", "web"]) {
        const inspectRaw = await ssh.exec(`docker inspect ${serviceName} --format '{{json .HostConfig}}'`, [])
        const hostConfig = JSON.parse(inspectRaw.stdout ?? "{}") as {
          ReadonlyRootfs?: boolean
          CapDrop?: string[] | null
          SecurityOpt?: string[] | null
        }
        if (hostConfig.ReadonlyRootfs !== true) {
          throw new Error(
            `Expected ${serviceName} HostConfig.ReadonlyRootfs=true, got ${String(hostConfig.ReadonlyRootfs)}`,
          )
        }
        if (!hostConfig.CapDrop?.includes("ALL")) {
          throw new Error(
            `Expected ${serviceName} HostConfig.CapDrop to include 'ALL', got ${JSON.stringify(hostConfig.CapDrop)}`,
          )
        }
        if (!hostConfig.SecurityOpt?.includes("no-new-privileges:true")) {
          throw new Error(
            `Expected ${serviceName} HostConfig.SecurityOpt to include 'no-new-privileges:true', got ${JSON.stringify(hostConfig.SecurityOpt)}`,
          )
        }
      }
      const roFail = await ssh.execCommand(
        `docker compose exec -T api sh -c "touch /app/.ro-should-fail 2>/dev/null"`,
        {
          cwd: appDir,
        },
      )
      if (roFail.code === 0) {
        throw new Error("Expected writing to /app/.ro-should-fail inside api container to fail (read_only rootfs)")
      }
      await ssh.exec(`docker compose exec -T api sh -c "touch /tmp/.tmp-ok && rm /tmp/.tmp-ok"`, [], { cwd: appDir })
      consola.success("Container hardening checks passed (read_only, cap_drop ALL, no-new-privileges, /tmp writable)")

      await assertMediaPermissionsAndWrite(ssh, appDir, mediaVolume)
      consola.success(`Post-deploy media ownership/permissions check passed (1000:1000 755, api writable)`)

      const gzCheck = await ssh.exec(`find ${appDir}/deployment/static -name "*.gz" | head -n 5`, [])
      if (!gzCheck.stdout?.trim()) {
        throw new Error(`Expected .gz files under ${appDir}/deployment/static after deploy`)
      }
      const lastGoodTag = await ssh.exec(`cat ${appDir}/.last-good-tag`, [])
      if (lastGoodTag.stdout?.trim() !== "vmtest") {
        throw new Error(`Expected .last-good-tag to be 'vmtest', got '${lastGoodTag.stdout?.trim()}'`)
      }
      const prevComposeCheck = await ssh.exec(
        `test -e ${appDir}/.docker-compose.prev.yaml && echo exists || echo gone`,
        [],
      )
      if (prevComposeCheck.stdout?.trim() !== "gone") {
        throw new Error(`Expected ${appDir}/.docker-compose.prev.yaml not to exist after successful deploy`)
      }
      consola.success("Automatic compress-static and .last-good-tag verification passed")
    })

    const gzipRes = await fetch(`http://localhost:${opts.httpPort}/static/images/crypto/ton.svg`, {
      headers: { "accept-encoding": "gzip" },
    })
    if (gzipRes.status !== 200) {
      throw new Error(`Expected HTTP 200 from /static/images/crypto/ton.svg, got ${gzipRes.status}`)
    }
    const contentEncoding = gzipRes.headers.get("content-encoding") ?? ""
    if (!contentEncoding.includes("gzip")) {
      throw new Error(
        `Expected content-encoding header to include 'gzip' for /static/images/crypto/ton.svg, got '${contentEncoding}'`,
      )
    }
    consola.success("Nginx gzip static asset header check passed (/static/images/crypto/ton.svg)")

    await assertHttpStatus(`http://localhost:${opts.httpPort}/static/images/crypto/btc.webp`, 200)
    consola.success("Static asset HTTP check passed (/static/images/crypto/btc.webp)")

    const parsedSettings = yaml.load(fs.readFileSync(settingsFile, "utf-8")) as { api: { jwtPrivateKey: string } }
    let adminUserId = ""
    await withGuestSsh(opts.sshPort, async (ssh) => {
      adminUserId = await execPsql(
        ssh,
        appDir,
        `SELECT id FROM public."user" WHERE email = '${TEST_ADMIN_EMAIL}' LIMIT 1;`,
      )
    })
    if (!adminUserId) {
      throw new Error(`Could not find admin user '${TEST_ADMIN_EMAIL}' id for /api/user/ip-info check`)
    }
    const nowSec = Math.floor(Date.now() / 1000)
    const adminJwt = signHs256Jwt(
      { id: adminUserId, role: "admin", iat: nowSec, exp: nowSec + 300 },
      parsedSettings.api.jwtPrivateKey,
    )
    const ipInfoRes = await fetch(`http://localhost:${opts.httpPort}/api/user/ip-info`, {
      headers: {
        authorization: `Bearer ${adminJwt}`,
        "x-forwarded-for": "1.2.3.4",
      },
    })
    if (ipInfoRes.status !== 200) {
      throw new Error(`Expected HTTP 200 from /api/user/ip-info, got ${ipInfoRes.status}`)
    }
    const ipInfoBody = (await ipInfoRes.json()) as { ip?: unknown }
    if (ipInfoBody.ip === "1.2.3.4") {
      throw new Error("Expected Traefik to ignore spoofed X-Forwarded-For: 1.2.3.4 header")
    }
    consola.success(`Cloudflare trustedIPs spoof protection check passed (ip=${String(ipInfoBody.ip)})`)

    const secondDeploy = await runDevopsScript("deploy", settingsFile)
    const secondDeployOutput = `${secondDeploy.stdout}\n${secondDeploy.stderr}`
    if (!secondDeployOutput.includes("compress-static: compressed=0 skipped=")) {
      throw new Error(
        `Expected second deploy output to include 'compress-static: compressed=0 skipped=', got:\n${secondDeployOutput.slice(-1500)}`,
      )
    }
    consola.success("Second deploy incremental compress-static skip check passed")

    const statusRes = await runDevopsScript("status", settingsFile)
    const statusOutput = `${statusRes.stdout}\n${statusRes.stderr}`
    if (
      !statusOutput.includes("Active release tag: vmtest") ||
      !statusOutput.includes("api") ||
      !statusOutput.includes("web")
    ) {
      throw new Error(`Unexpected ops:status output:\n${statusOutput}`)
    }
    await runDevopsScript("logs", settingsFile, ["api", "--tail", "20"])
    const cleanupRes = await runDevopsScript("cleanup", settingsFile, ["--keep", "5"])
    const cleanupOutput = `${cleanupRes.stdout}\n${cleanupRes.stderr}`
    if (!cleanupOutput.includes("image-cleanup:")) {
      throw new Error(`Expected ops:cleanup output to include 'image-cleanup:', got:\n${cleanupOutput}`)
    }
    consola.success("ops:status, ops:logs, and ops:cleanup checks passed")

    // Verify ops:sql (--read-only default, write block, --dry-run rollback, --apply commit)
    const sqlRoRes = await runDevopsScript("sql", settingsFile, [
      `SELECT email FROM public."user" WHERE email = '${TEST_ADMIN_EMAIL}';`,
    ])
    if (!sqlRoRes.stdout.includes(TEST_ADMIN_EMAIL)) {
      throw new Error(`Expected ops:sql read-only output to include '${TEST_ADMIN_EMAIL}', got:\n${sqlRoRes.stdout}`)
    }

    const sqlRoBlockedRes = await runDevopsScriptRaw("sql", settingsFile, [
      "CREATE TABLE public._vm_ro_blocked (id int);",
    ])
    if (sqlRoBlockedRes.code === 0) {
      throw new Error("Expected ops:sql read-only write attempt to exit non-zero")
    }

    const sqlTestFile = path.join(workdir, "vm-sql-test.sql")
    fs.writeFileSync(
      sqlTestFile,
      [
        "CREATE TABLE IF NOT EXISTS public._vm_sql_test (id int);",
        "INSERT INTO public._vm_sql_test (id) VALUES (42);",
        "SELECT count(*) FROM public._vm_sql_test;",
      ].join("\n"),
      "utf-8",
    )

    await runDevopsScript("sql", settingsFile, ["--dry-run", "--file", sqlTestFile])
    await withGuestSsh(opts.sshPort, async (ssh) => {
      const dryRunTable = await execPsql(ssh, appDir, "SELECT to_regclass('public._vm_sql_test');")
      if (dryRunTable !== "") {
        throw new Error(`Expected public._vm_sql_test not to exist after --dry-run, got '${dryRunTable}'`)
      }
    })

    await runDevopsScript("sql", settingsFile, ["--apply", "--file", sqlTestFile])
    await withGuestSsh(opts.sshPort, async (ssh) => {
      const appliedValue = await execPsql(ssh, appDir, "SELECT id FROM public._vm_sql_test;")
      if (appliedValue !== "42") {
        throw new Error(`Expected SELECT id FROM public._vm_sql_test to return '42', got '${appliedValue}'`)
      }
      await execPsql(ssh, appDir, "DROP TABLE public._vm_sql_test;")
    })
    consola.success("ops:sql verification checks passed (read-only, write blocked, dry-run rollback, apply commit)")

    // Verify automatic rollback on failed deploy (broken api image)
    const badBuildDir = fs.mkdtempSync(path.join(os.tmpdir(), "devops-bad-api-"))
    try {
      const badApiTarget = `127.0.0.1:${opts.registryPort}/app/api:badtag`
      const badWebTarget = `127.0.0.1:${opts.registryPort}/app/web:badtag`
      fs.writeFileSync(
        path.join(badBuildDir, "Dockerfile"),
        'FROM node:26.5-alpine\nCMD ["sh", "-c", "echo \'BADTAG_FATAL_BOOT_ERROR\' >&2; exit 1"]\n',
        "utf-8",
      )
      await execFileAsync("docker", ["build", "-t", badApiTarget, badBuildDir])
      await execFileAsync("docker", ["push", badApiTarget])
      await execFileAsync("docker", ["tag", `127.0.0.1:${opts.registryPort}/app/web:vmtest`, badWebTarget])
      await execFileAsync("docker", ["push", badWebTarget])
    } finally {
      fs.rmSync(badBuildDir, { recursive: true, force: true })
    }

    const badDeployRes = await runDevopsScriptRaw("deploy", settingsFile, ["--tag", "badtag", "--no-migrate"], {
      imageTag: "badtag",
    })
    if (badDeployRes.code === 0) {
      throw new Error("Expected deploy with broken api image tag 'badtag' to exit non-zero")
    }
    const badDeployOutput = `${badDeployRes.stdout}\n${badDeployRes.stderr}`
    if (!badDeployOutput.includes("Deploy failure diagnostics [stage: compose-up]")) {
      throw new Error(
        `Expected failed badtag deploy output to include 'Deploy failure diagnostics [stage: compose-up]', got:\n${badDeployOutput.slice(-2000)}`,
      )
    }
    if (!badDeployOutput.includes("BADTAG_FATAL_BOOT_ERROR")) {
      throw new Error(
        `Expected failed badtag deploy output to include 'BADTAG_FATAL_BOOT_ERROR', got:\n${badDeployOutput.slice(-2000)}`,
      )
    }

    await withGuestSsh(opts.sshPort, async (ssh) => {
      const lastGoodAfterRollback = await ssh.exec(`cat ${appDir}/.last-good-tag`, [])
      if (lastGoodAfterRollback.stdout?.trim() !== "vmtest") {
        throw new Error(
          `Expected .last-good-tag to remain 'vmtest' after rollback, got '${lastGoodAfterRollback.stdout?.trim()}'`,
        )
      }
      const apiImageAfterRollback = await ssh.exec(`docker inspect api --format '{{.Config.Image}}'`, [])
      if (!apiImageAfterRollback.stdout?.trim().endsWith(":vmtest")) {
        throw new Error(
          `Expected api container image to end with ':vmtest' after rollback, got '${apiImageAfterRollback.stdout?.trim()}'`,
        )
      }
    })
    await waitForHttpOk(`http://localhost:${opts.httpPort}/health`, 30_000)
    await waitForHttpOk(`http://localhost:${opts.httpPort}/`, 30_000)
    consola.success("Automatic rollback verification passed (badtag failed -> reverted to vmtest)")

    if (!opts.skipBackup) {
      let mediaRoot = ""
      const avatarRel = "avatars/vm-test-avatar.txt"
      const avatarContent = "avatar-ok-payload"
      const receiptRel = "receipts/vm-test-receipt.bin"
      const receiptBytes = crypto.randomBytes(2048)
      const receiptSha256 = crypto.createHash("sha256").update(receiptBytes).digest("hex")
      const receiptBase64 = receiptBytes.toString("base64")
      const privateRel = "private/vm-secret.txt"
      const privateContent = "private-secret-payload"
      const markerRel = "vm-test-marker.txt"
      const markerContent = "devops-vm-ok"
      const staleRel = "stale-should-be-removed.txt"
      const pgToken = `vm-token-${crypto.randomBytes(8).toString("hex")}`

      await withGuestSsh(opts.sshPort, async (ssh) => {
        mediaRoot = await getMediaVolumeMountpoint(ssh, mediaVolume)
        const adminExists = await execPsql(
          ssh,
          appDir,
          `SELECT email FROM public."user" WHERE email = '${TEST_ADMIN_EMAIL}';`,
        )
        if (adminExists !== TEST_ADMIN_EMAIL) {
          throw new Error(`Expected initial admin '${TEST_ADMIN_EMAIL}' in public."user", got '${adminExists}'`)
        }
        await execPsql(
          ssh,
          appDir,
          `CREATE TABLE public._vm_backup_test (id serial primary key, token text not null); INSERT INTO public._vm_backup_test (token) VALUES ('${pgToken}');`,
        )

        await ssh.exec(
          `mkdir -p ${mediaRoot}/avatars ${mediaRoot}/receipts ${mediaRoot}/private && ` +
            `printf '%s' '${avatarContent}' > ${mediaRoot}/${avatarRel} && ` +
            `printf '%s' '${receiptBase64}' | base64 -d > ${mediaRoot}/${receiptRel} && ` +
            `printf '%s' '${privateContent}' > ${mediaRoot}/${privateRel} && ` +
            `printf '%s' '${markerContent}' > ${mediaRoot}/${markerRel} && ` +
            `chmod -R 755 ${mediaRoot}`,
          [],
        )
      })

      await assertHttpStatus(`http://localhost:${opts.httpPort}/media/${avatarRel}`, 200, avatarContent)
      await assertHttpStatus(`http://localhost:${opts.httpPort}/media/${privateRel}`, 403)
      consola.success("Pre-backup media HTTP checks passed (avatar 200, private 403)")

      let apiStartedAtBeforeDump = ""
      await withGuestSsh(opts.sshPort, async (ssh) => {
        const startedRes = await ssh.exec(`docker inspect api --format '{{.State.StartedAt}}'`, [])
        apiStartedAtBeforeDump = (startedRes.stdout ?? "").trim()
      })

      await runDevopsScript("dump", settingsFile)
      if (!fs.existsSync(resticLocalDir) || fs.readdirSync(resticLocalDir).length === 0) {
        throw new Error(`Expected non-empty restic backup directory at ${resticLocalDir}`)
      }
      await withGuestSsh(opts.sshPort, async (ssh) => {
        const dumpTmp = await ssh.exec(`test -e /tmp/restic-db-dump && echo exists || echo gone`, [])
        if (dumpTmp.stdout?.trim() !== "gone") {
          throw new Error("Expected /tmp/restic-db-dump to be cleaned up after dump")
        }
        const apiStartedAtAfterDump = (
          await ssh.exec(`docker inspect api --format '{{.State.StartedAt}}'`, [])
        ).stdout?.trim()
        if (apiStartedAtAfterDump !== apiStartedAtBeforeDump) {
          throw new Error(
            `Expected live dump not to restart api (before=${apiStartedAtBeforeDump}, after=${apiStartedAtAfterDump})`,
          )
        }
      })
      consola.success("Live dump verification passed (zero restart)")

      await runDevopsScript("prune", settingsFile)
      consola.success("prune verification passed")

      await withGuestSsh(opts.sshPort, async (ssh) => {
        await ssh.exec(
          `find ${mediaRoot} -mindepth 1 -delete && printf 'stale' > ${mediaRoot}/${staleRel} && rm -rf /repo`,
          [],
        )
        await execPsql(
          ssh,
          appDir,
          `DROP TABLE IF EXISTS public._vm_backup_test; DELETE FROM public."user" WHERE email = '${TEST_ADMIN_EMAIL}';`,
        )
      })

      await runDevopsScript("restore", settingsFile)

      await withGuestSsh(opts.sshPort, async (ssh) => {
        const restoredToken = await execPsql(ssh, appDir, `SELECT token FROM public._vm_backup_test LIMIT 1;`)
        if (restoredToken !== pgToken) {
          throw new Error(`Restored DB token mismatch: expected '${pgToken}', got '${restoredToken}'`)
        }
        const restoredAdmin = await execPsql(
          ssh,
          appDir,
          `SELECT email FROM public."user" WHERE email = '${TEST_ADMIN_EMAIL}';`,
        )
        if (restoredAdmin !== TEST_ADMIN_EMAIL) {
          throw new Error(`Expected restored admin '${TEST_ADMIN_EMAIL}', got '${restoredAdmin}'`)
        }

        const checkText = async (rel: string, expected: string) => {
          const r = await ssh.exec(`cat ${mediaRoot}/${rel}`, [])
          if (r.stdout !== expected) {
            throw new Error(`Restored ${rel} mismatch: expected '${expected}', got '${r.stdout}'`)
          }
        }
        await checkText(avatarRel, avatarContent)
        await checkText(privateRel, privateContent)
        await checkText(markerRel, markerContent)

        const restoredSha = await ssh.exec(`sha256sum ${mediaRoot}/${receiptRel} | awk '{print $1}'`, [])
        if (restoredSha.stdout?.trim() !== receiptSha256) {
          throw new Error(
            `Restored ${receiptRel} sha256 mismatch: expected '${receiptSha256}', got '${restoredSha.stdout?.trim()}'`,
          )
        }

        const staleCheck = await ssh.exec(`test -e ${mediaRoot}/${staleRel} && echo exists || echo gone`, [])
        if (staleCheck.stdout?.trim() !== "gone") {
          throw new Error(`Expected stale file ${staleRel} to be removed on restore`)
        }

        const restoreTmp = await ssh.exec(`test -e /tmp/restic-restore && echo exists || echo gone`, [])
        if (restoreTmp.stdout?.trim() !== "gone") {
          throw new Error("Expected /tmp/restic-restore to be cleaned up after restore")
        }

        await assertMediaPermissionsAndWrite(ssh, appDir, mediaVolume)
      })

      await assertHttpStatus(`http://localhost:${opts.httpPort}/media/${avatarRel}`, 200, avatarContent)
      await assertHttpStatus(`http://localhost:${opts.httpPort}/media/${privateRel}`, 403)
      await assertHttpStatus(`http://localhost:${opts.httpPort}/static/images/crypto/btc.webp`, 200)
      consola.success(
        "restore verification passed (PostgreSQL, media, binary sha256, permissions, stale cleanup, HTTP)",
      )

      try {
        await runDevopsScript("healthcheck", settingsFile)
        await waitForHttpOk(`http://localhost:${opts.httpPort}/health`, 30_000)
        await waitForHttpOk(`http://localhost:${opts.httpPort}/`, 30_000)
      } catch (err) {
        await printGuestDiagnostics(opts.sshPort, appDir)
        throw err
      }

      await runDevopsScript("dump", settingsFile, ["--keep-stopped"])
      await withGuestSsh(opts.sshPort, async (ssh) => {
        const apiRunning = (await ssh.exec(`docker inspect api --format '{{.State.Running}}'`, [])).stdout?.trim()
        const webRunning = (await ssh.exec(`docker inspect web --format '{{.State.Running}}'`, [])).stdout?.trim()
        if (apiRunning !== "false" || webRunning !== "false") {
          throw new Error(
            `Expected api and web to remain stopped after dump --keep-stopped (api=${apiRunning}, web=${webRunning})`,
          )
        }
        if (opts.keep) {
          await ssh.exec(`docker compose up -d`, [], { cwd: appDir })
        }
      })
      consola.success("dump --keep-stopped verification passed")
    }

    consola.success("All @app/devops VM E2E checks passed!")

    if (opts.keep) {
      consola.box(
        [
          "VM is running (--keep). Press Ctrl+C to stop and clean up.",
          "",
          `Web URL:    http://localhost:${opts.httpPort}`,
          `Health URL: http://localhost:${opts.httpPort}/health`,
          `SSH:        ssh -i ${privateKeyPath} -p ${opts.sshPort} -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null root@127.0.0.1`,
          `Settings:   SETTINGS=${settingsFile}`,
        ].join("\n"),
      )

      process.removeListener("SIGINT", onSignal)
      process.removeListener("SIGTERM", onSignal)
      await new Promise<void>((resolve) => {
        const done = () => resolve()
        process.once("SIGINT", done)
        process.once("SIGTERM", done)
      })
    }
  } finally {
    process.removeListener("SIGINT", onSignal)
    process.removeListener("SIGTERM", onSignal)
    await cleanup()
  }
}

void main().catch((err) => {
  consola.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
})
