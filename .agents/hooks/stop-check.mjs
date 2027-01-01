import { execFileSync } from "node:child_process"
import fs from "node:fs"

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

  if (payload.terminationReason !== "NO_TOOL_CALL" || payload.continuationActive === true) {
    process.stdout.write("{}\n")
    return
  }

  const cwd = payload.cwd || process.cwd()
  const status = execFileSync("git", ["status", "--porcelain"], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  })

  const changedFiles = status
    .split("\n")
    .filter((line) => line.length >= 4)
    .map((line) => {
      const filePart = line.slice(3).trim()
      const renameIndex = filePart.indexOf(" -> ")
      return renameIndex >= 0 ? filePart.slice(renameIndex + 4) : filePart
    })

  const schemaChanged = changedFiles.some(
    (file) => file.startsWith("libs/share/src/lib/db/") && !/\.(?:spec|test)\.ts$/.test(file),
  )
  const migrationChanged = changedFiles.some((file) => file.startsWith("apps/api/src/db/migrations/drizzle/"))

  if (schemaChanged && !migrationChanged) {
    process.stdout.write(
      `${JSON.stringify({
        decision: "continue",
        reason:
          "Drizzle schema files under libs/share/src/lib/db/ were modified without a migration change in apps/api/src/db/migrations/drizzle/. Verify whether a migration is required and run `pnpm api:drizzle:check` before finishing.",
      })}\n`,
    )
    return
  }

  process.stdout.write("{}\n")
}

try {
  main()
} catch {
  process.stdout.write("{}\n")
}
