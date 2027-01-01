import {
  Controller,
  Get,
  Global,
  Injectable,
  Logger,
  Module,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from "@nestjs/common"
import { BaseCurrencyConverter, FiatCurrency, Token, TokenService, type BaseCoinId, type PricesData } from "@share"
import { platformSettings } from "@share/db/schema"
import { Env } from "@share/env"
import ms from "ms"
import { DatabaseService } from "../../db/database.service"

const COIN_ID_BY_TOKEN: Record<Token, BaseCoinId> = {
  [Token.BTC]: "bitcoin",
  [Token.ETH]: "ethereum",
  [Token.USDT]: "tether",
  [Token.USDC]: "usd-coin",
  [Token.USDS]: "usds",
  [Token.DAI]: "dai",
  [Token.TRX]: "tron",
  [Token.XMR]: "monero",
  [Token.SOL]: "solana",
  [Token.GRAM]: "the-open-network",
  [Token.BNB]: "binancecoin",
  [Token.POL]: "polygon-ecosystem-token",
  [Token.LTC]: "litecoin",
  [Token.XRP]: "ripple",
  [Token.ARB]: "arbitrum",
  [Token.AVAX]: "avalanche-2",
  [Token.OP]: "optimism",
  [Token.LINK]: "chainlink",
  [Token.DOGE]: "dogecoin",
}

const SYNC_INTERVAL_MS = ms("2m")
const STALE_AFTER_MS = ms("10m")

@Injectable()
export class CurrencyConverterService extends BaseCurrencyConverter implements OnApplicationBootstrap, OnModuleDestroy {
  protected readonly logger = new Logger(CurrencyConverterService.name)
  private lastSyncedAt: number | null = null
  private syncTimer: ReturnType<typeof setInterval> | null = null

  constructor(protected readonly database: DatabaseService) {
    super()
  }

  getPrices(): PricesData {
    return this.prices
  }

  getLastSyncedAt(): Date | null {
    return this.lastSyncedAt ? new Date(this.lastSyncedAt) : null
  }

  isRateStale(): boolean {
    if (!Env.isProduction()) {
      return false
    }
    if (!this.lastSyncedAt) {
      return true
    }
    return Date.now() - this.lastSyncedAt > STALE_AFTER_MS
  }

  /** Upserts prices_data & networks_data into platform_settings (id=1) for PostgreSQL format_and_convert(). */
  async ensurePlatformSettings(): Promise<void> {
    await this.database.db
      .insert(platformSettings)
      .values({
        id: 1,
        pricesData: this.prices,
        networksData: TokenService.networks,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: platformSettings.id,
        set: {
          pricesData: this.prices,
          networksData: TokenService.networks,
          updatedAt: new Date(),
        },
      })
  }

  async syncLiveRates(): Promise<boolean> {
    const ids = [...new Set(Object.values(COIN_ID_BY_TOKEN))].join(",")
    const url = `https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(ids)}&vs_currencies=usd,eur,rub`

    try {
      const res = await fetch(url, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      })
      if (!res.ok) {
        return false
      }
      const payload = (await res.json()) as Record<string, { usd?: number; eur?: number; rub?: number }>

      const nextPrices = { ...this.prices }
      for (const [tokenKey, coinId] of Object.entries(COIN_ID_BY_TOKEN) as Array<[Token, BaseCoinId]>) {
        const quote = payload[coinId]
        if (!quote) continue
        nextPrices[tokenKey] = {
          [FiatCurrency.USD]: quote.usd ? String(quote.usd) : nextPrices[tokenKey][FiatCurrency.USD],
          [FiatCurrency.EUR]: quote.eur ? String(quote.eur) : nextPrices[tokenKey][FiatCurrency.EUR],
          [FiatCurrency.RUB]: quote.rub ? String(quote.rub) : nextPrices[tokenKey][FiatCurrency.RUB],
        }
      }

      this.prices = nextPrices
      this.lastSyncedAt = Date.now()
      await this.ensurePlatformSettings()
      return true
    } catch (error) {
      this.logger.warn(`Rate sync skipped: ${error instanceof Error ? error.message : String(error)}`)
      return false
    }
  }

  onApplicationBootstrap(): void {
    void this.ensurePlatformSettings().catch((err) => {
      this.logger.warn(`Initial platform_settings sync skipped: ${err instanceof Error ? err.message : String(err)}`)
    })
    if (Env.isTest()) {
      return
    }
    void this.syncLiveRates()
    this.syncTimer = setInterval(() => {
      void this.syncLiveRates()
    }, SYNC_INTERVAL_MS)
  }

  onModuleDestroy(): void {
    if (this.syncTimer) {
      clearInterval(this.syncTimer)
      this.syncTimer = null
    }
  }
}

@Controller("currency-converter")
export class CurrencyConverterController {
  constructor(protected readonly currencyConverter: CurrencyConverterService) {}

  @Get("prices")
  getPrices() {
    return {
      prices: this.currencyConverter.getPrices(),
      lastSyncedAt: this.currencyConverter.getLastSyncedAt()?.toISOString() ?? null,
    }
  }
}

@Global()
@Module({
  controllers: [CurrencyConverterController],
  providers: [CurrencyConverterService],
  exports: [CurrencyConverterService],
})
export class CurrencyConverterModule {}
