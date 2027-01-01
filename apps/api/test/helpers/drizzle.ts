import { createDatabase, type AppDatabase } from "../../src/db/client"
import type { DatabaseService } from "../../src/db/database.service"
import type { TestDataSource } from "./data-source"

export function createTestDatabase(dataSource: TestDataSource) {
  const handle = createDatabase({ database: dataSource.database, max: 5 })
  return {
    ...handle,
    service: {
      db: handle.database,
      onModuleDestroy: async () => {},
    } as unknown as DatabaseService,
  }
}

export function asDatabaseService(database: AppDatabase) {
  return { db: database, onModuleDestroy: async () => {} } as unknown as DatabaseService
}
