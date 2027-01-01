import { Command } from "commander"
import consola from "consola"
import process from "process"
import { Config } from "./config"
import { run } from "./run"
import {
  pgIdentifierQuote,
  RESTIC_IMAGE,
  rsyncCommandPrefix,
  rsyncSshArgs,
  shellSingleQuote,
  SSHService,
  toNodeSshConfig,
} from "./utils"
import { mediaVolumeName } from "./utils/compose"

const program = new Command()

program.parse(process.argv)

void run(async () => {
  const { spinner, $ } = await import("zx")
  const restic = Config.deployment.restic

  const ssh = new SSHService()

  const options = Config.deployment.ssh
  await ssh.connect(toNodeSshConfig(options))

  try {
    const appDir = Config.deployment.appDir
    const mediaVolume = mediaVolumeName(Config.deployment.projectName)

    const quotedResticPassword = shellSingleQuote(restic.password)
    const quotedMediaVolume = shellSingleQuote(mediaVolume)
    const quotedPgPassword = shellSingleQuote(Config.postgres.password)
    const quotedPgUser = shellSingleQuote(Config.postgres.user)
    const quotedPgDb = shellSingleQuote(Config.postgres.db)
    const pgDbIdent = pgIdentifierQuote(Config.postgres.db)
    const pgUserIdent = pgIdentifierQuote(Config.postgres.user)

    // language=bash
    await ssh.exec(
      `
if [ -d "/repo" ]; then
 echo "Error: Cannot be restored because the repository already exists." >&2
 exit 1
fi
  `,
      [],
    )

    consola.info(`Backup uploading is started`)

    await spinner("Uploading...", async () => {
      // language=bash
      await $`
${rsyncCommandPrefix(options)} -avzh --delete --stats \
  -e "${rsyncSshArgs(options)}" \
  ${shellSingleQuote(`${restic.local}/`)} \
  ${shellSingleQuote(`${options.user}@${options.host}:/repo/`)}
  `
    })

    consola.success(`Backup is uploaded`)

    // language=bash
    await ssh.exec(
      String.raw`
docker container run --rm \
  -e RESTIC_REPOSITORY=/repo \
  -e RESTIC_PASSWORD=${quotedResticPassword} \
  -v /repo:/repo \
     ${RESTIC_IMAGE} check
  `,
      [],
    )

    console.info("Backup is ok")

    try {
      await ssh.exec(`docker compose up -d postgres`, [], {
        cwd: appDir,
      })

      // language=bash
      await ssh.exec(
        String.raw`
for i in $(seq 1 30); do
  if docker compose exec -T postgres pg_isready >/dev/null 2>&1; then
    exit 0
  fi
  sleep 1
done
echo "Postgres did not become ready within 30s" >&2
exit 1
      `,
        [],
        { cwd: appDir },
      )

      await ssh.exec(`docker compose stop api redis`, [], {
        cwd: appDir,
      })
      consola.info(`Services are stopped`)

      await ssh.exec(`rm -rf /tmp/restic-restore && mkdir -p /tmp/restic-restore`, [])

      // language=bash
      await ssh.exec(
        String.raw`
docker container run --rm \
  -e RESTIC_REPOSITORY=/repo \
  -e RESTIC_PASSWORD=${quotedResticPassword} \
  -v /repo:/repo \
  -v ${quotedMediaVolume}:/app/media \
  -v /tmp/restic-restore:/app/db \
  --entrypoint sh \
    ${RESTIC_IMAGE} -c "find /app/media -mindepth 1 -delete && restic restore latest --target /"
  `,
        [],
      )

      const dropDbSql = shellSingleQuote(`DROP DATABASE IF EXISTS ${pgDbIdent} WITH (FORCE);`)
      const createDbSql = shellSingleQuote(`CREATE DATABASE ${pgDbIdent} OWNER ${pgUserIdent};`)

      // language=bash
      await ssh.exec(
        `docker compose exec -T -e PGPASSWORD=${quotedPgPassword} postgres psql -U ${quotedPgUser} -d postgres -v ON_ERROR_STOP=1 -c ${dropDbSql} -c ${createDbSql}`,
        [],
        { cwd: appDir },
      )

      // language=bash
      await ssh.exec(
        `docker compose exec -T -e PGPASSWORD=${quotedPgPassword} postgres pg_restore -U ${quotedPgUser} -d ${quotedPgDb} --no-owner --no-privileges < /tmp/restic-restore/db.dump`,
        [],
        { cwd: appDir },
      )

      await ssh.exec(
        `mountpoint=$(docker volume inspect -f '{{ .Mountpoint }}' ${quotedMediaVolume} 2>/dev/null || true); if [ -n "$mountpoint" ] && [ -d "$mountpoint" ]; then chown -R 1000:1000 "$mountpoint" && chmod -R u=rwX,go=rX "$mountpoint"; fi`,
        [],
      )

      consola.success(`Backup is restored`)
    } finally {
      await ssh.exec(`rm -rf /tmp/restic-restore`, []).catch(() => undefined)
      await ssh.exec(`docker compose up -d`, [], {
        cwd: appDir,
      })
      consola.success(`Services are started`)
    }
  } finally {
    ssh.dispose()
  }
})
