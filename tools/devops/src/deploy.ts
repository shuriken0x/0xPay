import { Command, Option } from "commander"
import consola from "consola"
import fs from "fs"
import yaml from "js-yaml"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import path from "path"
import process from "process"

import { Config, settingsPath } from "./config"
import { run } from "./run"
import {
  buildImageCleanupCommand,
  printDeployFailureDiagnostics,
  resolveImageTag,
  rsyncCommandPrefix,
  rsyncSshArgs,
  shellSingleQuote,
  SSHService,
  toNodeSshConfig,
  type DeployFailureStage,
} from "./utils"
import { buildCompose, localProjectName, mediaVolumeName, type Compose } from "./utils/compose"
import { buildCompressStaticCommand } from "./utils/compress-static"
import { runHealthcheck } from "./utils/healthcheck"
import { repoRoot } from "./utils/paths"
import { selectServices } from "./utils/services"

const execFileAsync = promisify(execFile)

const program = new Command()
  .argument("[services...]", "app services to update (api, web); all when omitted")
  .addOption(new Option("--local", "render and run the generated Compose project on this machine without SSH or pull"))
  .addOption(new Option("--no-start", "upload and pull only"))
  .addOption(new Option("--no-healthcheck", "skip post-deploy healthcheck"))
  .addOption(new Option("--no-rollback", "do not automatically roll back to the previous release if healthcheck fails"))
  .addOption(new Option("--no-migrate", "skip explicit pre-deploy database migration step"))
  .addOption(new Option("--no-cleanup", "skip pruning old unused Docker images after successful deploy"))
  .addOption(new Option("--no-compress-static", "skip incremental gzip pre-compression of deployment/static"))
  .addOption(
    new Option("--force-compress-static", "force re-compression of all matching files in deployment/static").default(
      false,
    ),
  )
  .option(
    "-t, --tag <tag>",
    "Docker image tag to deploy or roll back to (defaults to IMAGE_TAG, 'local' for --local, or current git SHA)",
  )
  .parse(process.argv)

void run(async () => {
  const { $, cd, spinner, tmpdir } = await import("zx")

  const options = program.opts<{
    start: boolean
    healthcheck: boolean
    rollback: boolean
    migrate: boolean
    cleanup: boolean
    compressStatic: boolean
    forceCompressStatic: boolean
    local: boolean
    tag?: string
  }>()
  const tag = resolveImageTag({ tag: options.tag, local: options.local })
  console.info(`Using image tag: ${tag}`)
  const appDir = Config.deployment.appDir
  // Validates the names; infrastructure services (traefik, postgres, ...) are always brought up to date
  const services = selectServices(Config, program.args)
  const partial = program.args.length > 0

  // Use a fresh system temporary directory for local deployments. The Compose containers run as root and can leave
  // generated files owned by root, which makes a repository-local staging directory impossible to clean on the next run.
  const tempDir = tmpdir()
  fs.cpSync(path.join(repoRoot, "deployment"), path.join(tempDir, "deployment"), {
    recursive: true,
    preserveTimestamps: true,
  })
  if (options.local) {
    const localConfig = {
      ...Config,
      postgres: { ...Config.postgres, host: "127.0.0.1" },
      redis: { ...Config.redis, host: "127.0.0.1" },
    }
    fs.writeFileSync(path.join(tempDir, "settings.yaml"), yaml.dump(localConfig))
  } else {
    const rawSettings = yaml.load(fs.readFileSync(settingsPath, "utf-8")) as Record<string, unknown>
    delete rawSettings.deployment
    if (typeof rawSettings.sentry === "object" && rawSettings.sentry !== null && !Array.isArray(rawSettings.sentry)) {
      const sentry = rawSettings.sentry as Record<string, unknown>
      delete sentry.authToken
      delete sentry.org
      delete sentry.webProject
      delete sentry.url
    }
    fs.writeFileSync(path.join(tempDir, "settings.yaml"), yaml.dump(rawSettings, { lineWidth: 250 }), {
      encoding: "utf-8",
    })
  }
  cd(tempDir)

  // The base compose file is rendered to the project root, not uploaded as is
  const basePath = path.join(tempDir, "deployment", "docker-compose.yaml")
  const base = yaml.load(fs.readFileSync(basePath).toString("utf-8")) as Compose
  fs.rmSync(basePath)

  const basicAuth = Config.deployment.basicAuth
  // language=bash
  const { stdout: basicAuthLine } = await execFileAsync("htpasswd", ["-nbB", basicAuth.user, basicAuth.password])
  const basicAuthUsers = basicAuthLine.trim().replaceAll("$", () => "$$")

  const compose = buildCompose(base, Config, { tag, basicAuthUsers })
  fs.writeFileSync(
    path.join(tempDir, "docker-compose.yaml"),
    yaml.dump(compose, { lineWidth: 250, styles: { "!!null": "empty" } }),
    { encoding: "utf-8" },
  )

  if (options.local) {
    if (options.start) {
      const projectName = localProjectName(Config.deployment.projectName)
      await spinner("Starting local Compose project…", async () => {
        await execFileAsync(
          "docker",
          [
            "compose",
            "-p",
            projectName,
            "-f",
            path.join(tempDir, "docker-compose.yaml"),
            "up",
            "-d",
            "--remove-orphans",
            "--pull",
            "never",
            "traefik",
            "postgres",
            "redis",
            "nginx",
          ],
          { maxBuffer: 10 * 1024 * 1024 },
        )
        const composeFile = path.join(tempDir, "docker-compose.yaml")
        await execFileAsync("docker", [
          "compose",
          "-p",
          projectName,
          "-f",
          composeFile,
          "run",
          "--rm",
          "--no-deps",
          "-u",
          "0",
          "api",
          "sh",
          "-c",
          "chown -R 1000:1000 /app/media && chmod -R u=rwX,go=rX /app/media",
        ])
        await execFileAsync("docker", ["compose", "-p", projectName, "-f", composeFile, "up", "-d", "api", "web"])
      })
      console.info("Local Compose project is started")
    } else {
      console.info(`Local Compose project rendered to ${tempDir}`)
    }
    return
  }

  const sshOptions = Config.deployment.ssh
  const ssh = new SSHService()
  await ssh.connect(toNodeSshConfig(sshOptions))

  try {
    await ssh.exec(`mkdir -p ${shellSingleQuote(appDir)}`, [])

    const prevTagResult = await ssh.exec(`cat .last-good-tag 2>/dev/null || true`, [], { cwd: appDir })
    const prevTag = String(prevTagResult.stdout ?? "").trim()
    await ssh.exec(`if [ -f docker-compose.yaml ]; then cp docker-compose.yaml .docker-compose.prev.yaml; fi`, [], {
      cwd: appDir,
    })

    await spinner("Uploading...", async () => {
      // language=bash
      await $`cd ${shellSingleQuote(tempDir)} &&
${rsyncCommandPrefix(sshOptions)} -avzh --exclude='static/' --stats \
  -e "${rsyncSshArgs(sshOptions)}" \
  docker-compose.yaml settings.yaml deployment \
  ${shellSingleQuote(`${sshOptions.user}@${sshOptions.host}:${appDir}/`)}
  `
      await ssh.exec(`mkdir -p ${shellSingleQuote(`${appDir}/deployment/static`)}`, [])
      // language=bash
      await $`cd ${shellSingleQuote(tempDir)} &&
${rsyncCommandPrefix(sshOptions)} -avzh --delete --filter='P *.gz' --stats \
  -e "${rsyncSshArgs(sshOptions)}" \
  deployment/static/ \
  ${shellSingleQuote(`${sshOptions.user}@${sshOptions.host}:${appDir}/deployment/static/`)}
  `
    })
    console.info(`Project uploaded on server`)

    if (options.compressStatic) {
      let compressSummary = ""
      await spinner("Compressing static assets…", async () => {
        const compressResult = await ssh.exec(buildCompressStaticCommand({ force: options.forceCompressStatic }), [], {
          cwd: appDir,
        })
        compressSummary = String(compressResult.stdout ?? "").trim()
      })
      if (compressSummary) {
        consola.info(compressSummary)
      }
    }

    // Only the named app services get new images; `up -d` recreates nothing else unless its config changed
    const pullTargets = partial ? services.map((service) => shellSingleQuote(service.name)).join(" ") : ""
    const pullLabel = partial ? services.map((service) => service.name).join(" ") : "all images"
    await spinner(`Pulling ${pullLabel}…`, async () => {
      await ssh.exec(`docker compose pull ${pullTargets}`, [], { cwd: appDir })
    })
    console.info(`Images are pulled`)

    if (options.start) {
      await spinner(`Services are starting…`, async () => {
        // Create Compose-managed volumes before starting api so /app/media is owned by uid 1000 on first boot.
        await ssh.exec(`docker compose up --no-start --remove-orphans`, [], { cwd: appDir })

        const mediaVolume = mediaVolumeName(Config.deployment.projectName)
        await ssh.exec(
          `mountpoint=$(docker volume inspect -f '{{ .Mountpoint }}' ${shellSingleQuote(mediaVolume)} 2>/dev/null || true); if [ -n "$mountpoint" ] && [ -d "$mountpoint" ]; then chown -R 1000:1000 "$mountpoint" && chmod -R u=rwX,go=rX "$mountpoint"; fi`,
          [],
        )
        await ssh.exec(`chmod -R u=rwX,go=rX deployment/static`, [], { cwd: appDir })

        if (options.migrate) {
          await ssh.exec(`docker compose up -d --wait postgres redis`, [], { cwd: appDir })
          try {
            await ssh.exec(
              `docker compose run --rm --no-deps api node --enable-source-maps dist/main.js --migrate-only`,
              [],
              { cwd: appDir },
            )
          } catch (migrateError) {
            await printDeployFailureDiagnostics(ssh, appDir, "migrate", ["postgres", "api"])
            await ssh
              .exec(
                `if [ -f .docker-compose.prev.yaml ]; then cp .docker-compose.prev.yaml docker-compose.yaml; fi`,
                [],
                { cwd: appDir },
              )
              .catch(() => undefined)
            throw migrateError
          }
        }
      })

      let failureStage: DeployFailureStage = "compose-up"
      try {
        await spinner(`Starting containers…`, async () => {
          await ssh.exec(`docker compose up -d --remove-orphans`, [], { cwd: appDir })
        })
        console.info(`Services are started`)

        if (options.healthcheck) {
          failureStage = "healthcheck"
          await runHealthcheck(ssh, Config)
        }
      } catch (deployError) {
        await printDeployFailureDiagnostics(ssh, appDir, failureStage, ["api", "web"])
        if (options.rollback && prevTag && prevTag !== tag) {
          consola.warn(`Deploy or healthcheck failed for tag ${tag}; rolling back to ${prevTag}...`)
          try {
            await ssh.exec(
              `if [ -f .docker-compose.prev.yaml ]; then cp .docker-compose.prev.yaml docker-compose.yaml; fi`,
              [],
              { cwd: appDir },
            )
            await ssh.exec(`docker compose up -d --remove-orphans`, [], { cwd: appDir })
            await runHealthcheck(ssh, Config)
            consola.success(`Rollback to ${prevTag} succeeded`)
          } catch (rollbackError) {
            consola.error(
              `Rollback to ${prevTag} failed: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`,
            )
          }
        }
        throw deployError
      }

      await ssh.exec(`printf '%s\n' ${shellSingleQuote(tag)} > .last-good-tag && rm -f .docker-compose.prev.yaml`, [], {
        cwd: appDir,
      })

      if (options.cleanup) {
        const cleanupResult = await ssh.exec(buildImageCleanupCommand([Config.api.image, Config.web.image], 5), [], {
          cwd: appDir,
        })
        const summary = String(cleanupResult.stdout ?? "").trim()
        if (summary) {
          consola.info(summary)
        }
      }
    } else {
      console.warn("Services are not started because --no-start flag")
    }
  } finally {
    ssh.dispose()
  }
})
