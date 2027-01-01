import { Inject, Injectable, Logger, OnApplicationBootstrap, Optional } from "@nestjs/common"
import { DiscoveryService, MetadataScanner } from "@nestjs/core"
import { ErrorService } from "@share/errors"
import { MQ } from "./mq"
import { MQ_ERROR_HANDLER, MQ_WORK_METADATA } from "./mq.consts"
import type { MQErrorHandler, MQWorkerMetadata } from "./mq.interfaces"

@Injectable()
export class MQExplorer implements OnApplicationBootstrap {
  private readonly logger = new Logger(MQExplorer.name)

  private readonly workers = new Map<
    string,
    {
      service: string
      method: string
    }
  >()

  constructor(
    private readonly discovery: DiscoveryService,
    private readonly metadataScanner: MetadataScanner,
    private readonly mq: MQ,
    @Optional() @Inject(MQ_ERROR_HANDLER) private readonly onError?: MQErrorHandler,
  ) {}

  private async register(metadata: MQWorkerMetadata, instance: any, methodName: string): Promise<void> {
    const method = Reflect.get(instance, methodName)
    await this.mq.work(metadata.name, metadata.options as any, async (...args: any[]) => {
      try {
        return await method.apply(instance, args)
      } catch (e) {
        const jobIds = args[0]?.map((job: { id: string }) => job.id)
        this.logger.error({
          message: "Unable to process job",
          error: ErrorService.serialize(e, { stack: true }),
          data: {
            queue: metadata.name,
            jobIds,
          },
        })
        this.onError?.(e, {
          source: "worker",
          queue: metadata.name,
          jobIds,
        })
        throw e
      }
    })
    this.logger.log({
      message: "Worker is registered",
      data: {
        service: instance.constructor.name,
        method: methodName,
      },
    })
  }

  async onApplicationBootstrap(): Promise<void> {
    const found: { metadata: MQWorkerMetadata; instance: any; methodName: string }[] = []

    // An alias (`useExisting`) is a second wrapper around the same instance and must not register a second worker
    const seen = new Set<object>()

    const providers = this.discovery.getProviders()
    for (const wrapper of providers) {
      const instance = wrapper.instance
      if (!instance || typeof instance !== "object" || seen.has(instance)) {
        continue
      }
      seen.add(instance)

      const prototype = Object.getPrototypeOf(instance)

      this.metadataScanner.scanFromPrototype(instance, prototype, (methodName) => {
        const methodRef = instance[methodName]
        const metadata = Reflect.getMetadata(MQ_WORK_METADATA, methodRef)
        if (!metadata) {
          return
        }

        found.push({ metadata: metadata as MQWorkerMetadata, instance, methodName })
      })
    }

    // Registrations are awaited one by one: a failed mq.work must fail the application start instead of becoming an
    // unhandled rejection, and Nest must not report the module as initialized before the workers are registered
    for (const { metadata, instance, methodName } of found) {
      await this.register(metadata, instance, methodName)
    }
  }
}
