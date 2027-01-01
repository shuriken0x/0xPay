import { Env } from "@share/env"
import process from "process"
import { databaseConfig } from "./config"
import { loadSettings } from "./settings.loader"

export default function () {
  if (!Env.isDevelopment() && !Env.isTest() && !Env.isProduction()) {
    throw new Error(`Provided NODE_ENV(${process.env.NODE_ENV}) is invalid`)
  }
  return databaseConfig(loadSettings())
}
