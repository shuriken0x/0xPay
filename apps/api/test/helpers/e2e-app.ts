import { NestFactory } from "@nestjs/core"
import type { NestExpressApplication } from "@nestjs/platform-express"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import type { AppDatabase } from "../../src/db/client"
import { DatabaseService } from "../../src/db/database.service"
import { createTestDataSource } from "./data-source"
import { getTestDatabaseName } from "./test-database"

export type E2eTestApp = {
  app: NestExpressApplication
  database: AppDatabase
  url: string
}

/**
 * Starts the real AppModule on an ephemeral local port. The database is
 * prepared with the worker's Drizzle migrations first.
 */
export async function createE2eTestApp(workerId = process.env.VITEST_WORKER_ID ?? "1"): Promise<E2eTestApp> {
  const database = getTestDatabaseName({ workerId })
  process.env.TEST_DATABASE_NAME = database
  process.env.TEST_MEDIA_ROOT ??= path.join(os.tmpdir(), `0xpay-e2e-media-${workerId}`)

  const schemaDataSource = await createTestDataSource({ database })
  await schemaDataSource.destroy()

  const { AppBootstrap } = await import("../../src/app.bootstrap")
  const { AppModule } = await import("../../src/app.module")
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
    rawBody: true,
    logger: ["error"],
  })
  await AppBootstrap.upgrade(app)
  await app.listen(0, "127.0.0.1")

  const { port } = app.getHttpServer().address() as AddressInfo
  return { app, database: app.get(DatabaseService).db, url: `http://127.0.0.1:${port}` }
}

export async function closeE2eTestApp(testApp: E2eTestApp | undefined) {
  try {
    await testApp?.app.close()
  } finally {
    delete process.env.TEST_DATABASE_NAME
  }
}
