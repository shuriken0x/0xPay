import { jsonb, pgTable, smallint, timestamp } from "drizzle-orm/pg-core"
import type { Blockchain } from "../../blockchain.enum"
import type { PricesData } from "../../currency-converter"
import type { Token } from "../../token.enum"
import type { TokenNetworkMetadata } from "../../token.service"

export type NetworksMetadataMap = Record<Blockchain, Partial<Record<Token, TokenNetworkMetadata>>>

export const platformSettings = pgTable("platform_settings", {
  id: smallint("id").primaryKey().default(1),
  pricesData: jsonb("prices_data").$type<PricesData>().notNull(),
  networksData: jsonb("networks_data").$type<NetworksMetadataMap>().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
})
