import { DynamicModule, Global, Module } from "@nestjs/common"
import { WsRateLimitGuard } from "./ws-rate-limit.guard"
import { WsRateLimitService } from "./ws-rate-limit.service"
import {
  WS_RATE_LIMIT_OPTIONS,
  type WsRateLimitModuleAsyncOptions,
  type WsRateLimitModuleOptions,
} from "./ws-rate-limit.types"

/** Global module providing Redis-backed WebSocket rate limiting via `WsRateLimitGuard`. */
@Global()
@Module({})
export class WsRateLimitModule {
  static forRoot(options: WsRateLimitModuleOptions): DynamicModule {
    return {
      module: WsRateLimitModule,
      providers: [{ provide: WS_RATE_LIMIT_OPTIONS, useValue: options }, WsRateLimitService, WsRateLimitGuard],
      exports: [WsRateLimitService, WsRateLimitGuard],
    }
  }

  static forRootAsync(options: WsRateLimitModuleAsyncOptions): DynamicModule {
    return {
      module: WsRateLimitModule,
      imports: options.imports ?? [],
      providers: [
        {
          provide: WS_RATE_LIMIT_OPTIONS,
          inject: options.inject ?? [],
          useFactory: options.useFactory,
        },
        WsRateLimitService,
        WsRateLimitGuard,
      ],
      exports: [WsRateLimitService, WsRateLimitGuard],
    }
  }
}
