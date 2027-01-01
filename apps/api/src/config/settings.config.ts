import { ConfigType, registerAs } from "@nestjs/config"
import { loadSettings } from "./settings.loader"

export const settingsConfig = registerAs("settings", loadSettings)
export type Settings = ConfigType<typeof settingsConfig>
