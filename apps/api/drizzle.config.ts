import { defineConfig } from "drizzle-kit"
import { ConfigService } from "./src/config/config.service"

const { host, port, user, password, db } = ConfigService.getConfig().postgres

export default defineConfig({
  dialect: "postgresql",
  schema: "../../libs/share/src/lib/db/schema/index.ts",
  out: "./src/db/migrations/drizzle",
  dbCredentials: { host, port, user, password, database: db },
})
