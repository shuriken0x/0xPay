import { Env } from "@share/env"
import appRoot from "app-root-path"
import path from "path"
import { isTestDatabase, loadSettings, testDatabaseName, type Settings } from "./settings.loader"

/** Compatibility helpers for code that runs before the Nest container exists. */
export class ConfigService {
  static readonly assetsRoot = path.join(appRoot.path, "assets")
  static readonly testDatabaseSuffix = "_test"

  static get mediaRoot(): string {
    return Env.isTest() && process.env.TEST_MEDIA_ROOT
      ? path.resolve(process.env.TEST_MEDIA_ROOT)
      : path.join(appRoot.path, "media")
  }

  static get mediaPrivateRoot(): string {
    return path.join(ConfigService.mediaRoot, "private")
  }

  static testDatabaseName(db: string, workerId?: string | number) {
    return testDatabaseName(db, workerId)
  }
  static isTestDatabase(db: string) {
    return isTestDatabase(db)
  }
  static getConfig(): Settings {
    return loadSettings()
  }
}
