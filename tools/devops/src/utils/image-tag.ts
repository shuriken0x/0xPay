import { execFileSync } from "node:child_process"
import { repoRoot } from "./paths"

/**
 * Resolves the Docker image tag used for builds and deployments.
 * Priority: explicit `--tag` option -> `IMAGE_TAG` env -> `"local"` (when `--local`) -> current git short SHA -> `"latest"`.
 */
export function resolveImageTag(options?: { tag?: string; local?: boolean }): string {
  const explicit = options?.tag?.trim()
  if (explicit) return explicit

  const envTag = process.env.IMAGE_TAG?.trim()
  if (envTag) return envTag

  if (options?.local) return "local"

  try {
    const sha = execFileSync("git", ["rev-parse", "--short=12", "HEAD"], {
      cwd: repoRoot,
      encoding: "utf-8",
    }).trim()
    if (sha) return sha
  } catch {
    // Fall back to "latest" outside a git repository or when git is unavailable
  }

  return "latest"
}
