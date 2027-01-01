import { MQExplorer } from "@mq/mq.explorer"
import { DynamicModule, Module, Provider } from "@nestjs/common"
import { DiscoveryModule, MetadataScanner } from "@nestjs/core"
import { ConstructorOptions } from "pg-boss"
import { MQ } from "./mq"
import { MQ_ERROR_HANDLER } from "./mq.consts"
import type { MQErrorHandler } from "./mq.interfaces"

@Module({})
export class MQModule {
  static forRoot(options: MQModuleOptions): DynamicModule {
    const providers: Provider[] = [
      {
        provide: MQ_ERROR_HANDLER,
        useValue: options.onError,
      },
      {
        provide: MQ,
        inject: [],
        useFactory: async () => {
          return await MQ.initialize(options)
        },
      },
      MQExplorer,
      MetadataScanner,
    ]

    return {
      global: true,
      module: MQModule,
      imports: [DiscoveryModule],
      providers,
      exports: [MQ],
    }
  }
}

export type MQModuleOptions = {
  connection: {
    host: string
    port: number
    username: string
    password: string
    database: string
  }
  declare: (mq: MQ) => Promise<void>
  options: Omit<ConstructorOptions, "connectionString">
  onError?: MQErrorHandler
}
