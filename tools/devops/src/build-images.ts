import { Command, Option } from "commander"
import { consola } from "consola"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import process from "process"
import { Config } from "./config"
import { run } from "./run"
import { buildWebSentryDockerArgs, resolveImageTag } from "./utils"
import { repoRoot } from "./utils/paths"
import { selectServices } from "./utils/services"

const execFileAsync = promisify(execFile)

const program = new Command()
  .argument("[services...]", "app services to build (api, web); all when omitted")
  .addOption(new Option("--no-push", "build only"))
  .option("-t, --tag <tag>", "Docker image tag (defaults to IMAGE_TAG or current git SHA)")
  .parse(process.argv)

void run(async () => {
  const options = program.opts<{ push: boolean; tag?: string }>()
  const tag = resolveImageTag({ tag: options.tag })
  consola.info(`Using image tag: ${tag}`)
  const services = selectServices(Config, program.args).map((service) => ({
    ...service,
    image: `${service.image}:${tag}`,
  }))

  // One by one: parallel builds compete for CPU, and unchanged services are mostly taken from the build cache
  for (const { name, image, dockerfile } of services) {
    await spinner(`Building ${name} image...`, async () => {
      const sentryBuild = name === "web" ? buildWebSentryDockerArgs(Config.sentry, tag) : { args: [] }
      // Host network for the RUN steps (pnpm install --frozen-lockfile): a VPN on the build machine (Outline) cuts the default bridge
      // network off the internet. The resulting image is not affected
      await execFileAsync(
        "docker",
        ["image", "build", "--network", "host", ...sentryBuild.args, "-t", image, "-f", dockerfile, "./"],
        {
          cwd: repoRoot,
          maxBuffer: 10 * 1024 * 1024,
          ...(sentryBuild.env ? { env: { ...process.env, ...sentryBuild.env } } : {}),
        },
      )
    })
    consola.success(`Built ${image}`)
  }

  if (options.push) {
    await spinner("Pushing...", async () => {
      await Promise.all(services.map(({ image }) => $`docker image push ${image}`))
    })
    consola.success(`Images are pushed: ${services.map(({ name }) => name).join(", ")}`)
  } else {
    consola.warn(`Images are not pushed`)
  }
})
