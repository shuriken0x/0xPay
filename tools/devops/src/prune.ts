import consola from "consola"
import { Config } from "./config"
import { run } from "./run"
import { RESTIC_IMAGE, shellSingleQuote, SSHService, toNodeSshConfig } from "./utils"

void run(async () => {
  const ssh = new SSHService()

  const options = Config.deployment.ssh
  await ssh.connect(toNodeSshConfig(options))

  try {
    const restic = Config.deployment.restic
    const quotedResticPassword = shellSingleQuote(restic.password)

    // language=bash
    await ssh.exec(
      String.raw`
docker container run --rm \
  -e RESTIC_REPOSITORY=/repo \
  -e RESTIC_PASSWORD=${quotedResticPassword} \
  -v /repo:/repo \
     ${RESTIC_IMAGE} prune --max-repack-size 2G  --max-unused 5% --verbose 2
  `,
      [],
    )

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

    consola.success("Pruned")
  } finally {
    ssh.dispose()
  }
})
