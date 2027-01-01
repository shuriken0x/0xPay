import { dropDatabase } from "../harness"
import { pgConfig, templateDbName } from "./config"

export default async function globalTeardown(): Promise<void> {
  if (process.env.E2E_KEEP_DBS === "1" || process.env.E2E_ATTACH_URL?.trim()) {
    return
  }

  await dropDatabase(pgConfig, templateDbName).catch(() => undefined)
}
