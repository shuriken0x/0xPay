import { Command } from "commander"
import consola from "consola"
import process from "process"
import { Config } from "./config"
import { run } from "./run"
import { RESTIC_IMAGE, rsyncCommandPrefix, rsyncSshArgs, shellSingleQuote, SSHService, toNodeSshConfig } from "./utils"
import { mediaVolumeName } from "./utils/compose"

const program = new Command()
  .option("--stop", "stop api and web before backup for a cold, zero-write snapshot, then restart them")
  .option(
    "--keep-stopped",
    "stop api and web before backup and leave them stopped afterward (for server migration; implies --stop)",
  )
  .parse(process.argv)

void run(async () => {
  const { spinner, $ } = await import("zx")
  const cliOptions = program.opts<{ stop?: boolean; keepStopped?: boolean }>()
  const shouldStop = Boolean(cliOptions.stop || cliOptions.keepStopped)
  const keepStopped = Boolean(cliOptions.keepStopped)

  const options = Config.deployment.ssh
  const ssh = new SSHService()

  await ssh.connect(toNodeSshConfig(options))

  try {
    const appDir = Config.deployment.appDir
    const restic = Config.deployment.restic
    const mediaVolume = mediaVolumeName(Config.deployment.projectName)

    const quotedPgPassword = shellSingleQuote(Config.postgres.password)
    const quotedPgUser = shellSingleQuote(Config.postgres.user)
    const quotedPgDb = shellSingleQuote(Config.postgres.db)
    const quotedResticPassword = shellSingleQuote(restic.password)
    const quotedMediaVolume = shellSingleQuote(mediaVolume)

    try {
      if (shouldStop) {
        await ssh.exec(`docker compose stop api web`, [], {
          cwd: appDir,
        })
        consola.info(`API and web services are stopped`)
      }

      await ssh.exec(`rm -rf /tmp/restic-db-dump && mkdir -p /tmp/restic-db-dump`, [])

      // language=bash
      await ssh.exec(
        `docker compose exec -T -e PGPASSWORD=${quotedPgPassword} postgres pg_dump -U ${quotedPgUser} -d ${quotedPgDb} -Fc -Z 5 > /tmp/restic-db-dump/db.dump`,
        [],
        {
          cwd: appDir,
        },
      )
      consola.info(`Database dump created`)

      // language=bash
      await ssh.exec(
        String.raw`
if [ ! -d "/repo" ]; then
  docker run --rm \
  -v /repo:/repo \
  -e RESTIC_REPOSITORY=/repo \
  -e RESTIC_PASSWORD=${quotedResticPassword} \
  ${RESTIC_IMAGE} init
fi
  `,
        [],
      )

      // language=bash
      await ssh.exec(
        String.raw`
docker container run --rm \
  -w /app \
  -e RESTIC_REPOSITORY=/repo \
  -e RESTIC_PASSWORD=${quotedResticPassword} \
  -v /repo:/repo \
  -v ${quotedMediaVolume}:/app/media:ro \
  -v /tmp/restic-db-dump:/app/db:ro \
  --entrypoint sh \
    ${RESTIC_IMAGE} -c "restic backup /app && restic forget --keep-daily 7 --keep-weekly 4 --keep-monthly 6"
 `,
        [],
      )
      consola.success(`Backup is created`)
    } finally {
      await ssh.exec(`rm -rf /tmp/restic-db-dump`, []).catch(() => undefined)
      if (shouldStop && !keepStopped) {
        await ssh.exec(`docker compose up -d`, [], {
          cwd: appDir,
        })
        consola.success(`Services are started`)
      } else if (keepStopped) {
        consola.warn(`api and web were intentionally left stopped (--keep-stopped)`)
      }
    }

    consola.info(`Backup downloading is started`)

    await spinner("Downloading...", async () => {
      // language=bash
      await $`
${rsyncCommandPrefix(options)} -avzh --delete --stats \
  -e "${rsyncSshArgs(options)}" \
  ${shellSingleQuote(`${options.user}@${options.host}:/repo/`)} \
  ${shellSingleQuote(restic.local)}
  `
    })
    consola.success(`Backup is downloaded`)
  } finally {
    ssh.dispose()
  }
})
