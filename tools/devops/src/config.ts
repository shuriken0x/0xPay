import fs from "fs"
import yaml from "js-yaml"
import path from "path"
import { settingsSchema, type Settings } from "./schema"
import { repoRoot } from "./utils/paths"

export { settingsSchema, type Settings }

export const settingsPath = path.resolve(repoRoot, process.env.SETTINGS || "settings.yaml")

export const Config = settingsSchema.parse(yaml.load(fs.readFileSync(settingsPath).toString("utf-8")))
