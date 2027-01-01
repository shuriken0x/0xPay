import { Command } from "commander"
import consola from "consola"
import fs from "node:fs"
import path from "node:path"
import process from "process"
import { Config } from "./config"
import { run } from "./run"
import { buildPsqlExecCommand, resolveSqlMode, SSHService, toNodeSshConfig, wrapSqlForMode } from "./utils"
import { repoRoot } from "./utils/paths"

const program = new Command()
  .argument("[query]", "inline SQL query (allowed in --read-only mode only)")
  .option("-f, --file <path>", "path to a .sql file (required for --dry-run and --apply)")
  .option("--read-only", "execute inside a PostgreSQL READ ONLY transaction (default)")
  .option("--dry-run", "execute .sql file inside a transaction and ROLLBACK at the end")
  .option("--apply", "execute .sql file inside a single atomic transaction and COMMIT")
  .parse(process.argv)

void run(async () => {
  const options = program.opts<{
    file?: string
    readOnly?: boolean
    dryRun?: boolean
    apply?: boolean
  }>()

  const query = program.args[0]
  const mode = resolveSqlMode(options)

  if (query !== undefined && options.file !== undefined) {
    throw new Error("Provide either an inline SQL query or --file, not both")
  }
  if (query === undefined && options.file === undefined) {
    throw new Error("Provide an inline SQL query or --file <path>")
  }
  if ((mode === "dry-run" || mode === "apply") && options.file === undefined) {
    throw new Error(`--file <path> is required when using --${mode}`)
  }

  let rawSql: string
  if (options.file !== undefined) {
    const resolvedFilePath = path.isAbsolute(options.file)
      ? options.file
      : path.resolve(process.env.INIT_CWD ?? repoRoot, options.file)
    rawSql = fs.readFileSync(resolvedFilePath, "utf-8")
  } else {
    rawSql = query ?? ""
  }

  const wrappedSql = wrapSqlForMode(rawSql, mode)
  const command = buildPsqlExecCommand(Config, mode)

  consola.info(`Executing SQL in ${mode} mode...`)

  const ssh = new SSHService()
  await ssh.connect(toNodeSshConfig(Config.deployment.ssh))

  try {
    await ssh.exec(command, [], {
      cwd: Config.deployment.appDir,
      stdin: wrappedSql,
      onStdout: (chunk: Buffer) => {
        process.stdout.write(chunk)
      },
      onStderr: (chunk: Buffer) => {
        process.stderr.write(chunk)
      },
    })
  } finally {
    ssh.dispose()
  }

  if (mode === "dry-run") {
    consola.success("Dry-run completed (transaction rolled back)")
  } else if (mode === "apply") {
    consola.success("SQL applied and committed")
  } else {
    consola.success("Read-only SQL completed")
  }
})
