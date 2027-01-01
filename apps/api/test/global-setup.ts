import { ConfigService } from "../src/config/config.service"
import { ensureTestDatabase, getTestDatabaseName } from "./helpers/test-database"

/**
 * Vitest globalSetup of integration and live tests (NODE_ENV=test): creates the base test database
 * ("<db>_test" on the development server) when it does not exist yet. Worker-specific databases
 * are created on demand by createTestDataSource.
 */
export default async function setup() {
  const db = getTestDatabaseName()
  if (!ConfigService.isTestDatabase(db)) {
    throw new Error(`Integration tests must run with NODE_ENV=test (database "${db}" is not a test database)`)
  }
  await ensureTestDatabase(db)
}
