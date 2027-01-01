import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

function readStdin() {
  try {
    return fs.readFileSync(0, "utf8")
  } catch {
    return ""
  }
}

function main() {
  const raw = readStdin().trim()
  const payload = raw ? JSON.parse(raw) : {}
  const cwd = payload.cwd || (Array.isArray(payload.workspacePaths) && payload.workspacePaths[0]) || process.cwd()

  const parts = []
  try {
    const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim()
    if (branch === "main") {
      parts.push("Branch: main (create a feature branch before code edits)")
    } else if (branch) {
      parts.push(`Branch: ${branch}`)
    }
  } catch {
    // Not a git repo or git unavailable; skip branch note.
  }

  const devSettingsPath = path.join(cwd, "dev-settings.yaml")
  if (!fs.existsSync(devSettingsPath)) {
    parts.push("dev-settings.yaml is missing")
  }

  if (parts.length === 0) {
    process.stdout.write("{}\n")
    return
  }

  process.stdout.write(
    `${JSON.stringify({
      injectSteps: [{ systemMessage: { systemMessage: `[workspace-context] ${parts.join(" | ")}` } }],
    })}\n`,
  )
}

try {
  main()
} catch {
  process.stdout.write("{}\n")
}
