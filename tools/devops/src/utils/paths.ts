import path from "node:path"

/** Monorepo root (tools/devops/src/utils -> ../../../..) */
export const repoRoot = path.resolve(import.meta.dirname, "../../../..")
