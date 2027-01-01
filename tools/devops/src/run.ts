import { repoRoot } from "./utils/paths"
import { SSHExecError } from "./utils/ssh.service"

export async function run(script: () => Promise<void>) {
  await import("zx/globals") // installs $, cd, fs... on globalThis
  $.quote = (v) => v
  $.verbose = false

  // pnpm --filter starts the script in tools/devops, while paths in the scripts are relative to the repo root.
  // zx captures the cwd when it is imported, so process.chdir alone does not affect $`...`: set $.cwd as well
  process.chdir(repoRoot)
  $.cwd = repoRoot

  try {
    await script()
  } catch (e) {
    if (e instanceof SSHExecError) {
      console.error(e)
    } else {
      console.error(e)
    }
    process.exit(1)
  }
}
