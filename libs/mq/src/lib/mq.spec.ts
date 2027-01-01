import { Logger } from "@nestjs/common"
import type { DiscoveryService, MetadataScanner } from "@nestjs/core"
import type { Job } from "pg-boss"
import { describe, expect, it, vi } from "vitest"
import type { MQ } from "./mq"
import { MQWork } from "./mq-work.decorator"
import { MQ_WORK_METADATA } from "./mq.consts"
import { MQExplorer } from "./mq.explorer"
import type { MQErrorHandler } from "./mq.interfaces"
import { defineQueue } from "./mq.queue"

describe("defineQueue", () => {
  it("returns an object containing the queue name", () => {
    const queue = defineQueue<{ userId: string }>("user.created")
    expect(queue).toEqual({ name: "user.created" })
  })
})

describe("MQWork", () => {
  it("attaches MQ_WORK_METADATA with name and options to the decorated method", () => {
    const queue = defineQueue<{ id: number }>("order.sync")
    const options = { batchSize: 5 }

    class TestWorker {
      @MQWork(queue, options)
      async handle(jobs: Job<{ id: number }>[]) {
        return jobs.length
      }
    }

    const metadata = Reflect.getMetadata(MQ_WORK_METADATA, TestWorker.prototype.handle)
    expect(metadata).toEqual({ name: "order.sync", options })
  })
})

describe("MQExplorer.onApplicationBootstrap", () => {
  function createExplorer(instances: object[], mqWork: ReturnType<typeof vi.fn>, onError?: MQErrorHandler) {
    const discovery = {
      getProviders: () => instances.map((instance) => ({ instance })),
    } as unknown as DiscoveryService

    const metadataScanner = {
      scanFromPrototype: (_instance: object, prototype: object, callback: (name: string) => void) => {
        for (const name of Object.getOwnPropertyNames(prototype)) {
          if (name === "constructor") continue
          callback(name)
        }
      },
    } as unknown as MetadataScanner

    const mq = { work: mqWork } as unknown as MQ

    return new MQExplorer(discovery, metadataScanner, mq, onError)
  }

  it("registers workers sequentially via mq.work and binds instance as this", async () => {
    const firstQueue = defineQueue<{ value: string }>("queue.first")
    const secondQueue = defineQueue<{ value: string }>("queue.second")
    const calls: string[] = []
    const registeredHandlers = new Map<string, (...args: any[]) => Promise<unknown>>()

    class FirstWorker {
      label = "first-instance"

      @MQWork(firstQueue, { batchSize: 2 })
      async process(jobs: Job<{ value: string }>[]) {
        return `${this.label}:${jobs[0].data.value}`
      }
    }

    class SecondWorker {
      @MQWork(secondQueue)
      async run(jobs: Job<{ value: string }>[]) {
        return jobs.length
      }
    }

    const mqWork = vi.fn(async (name: string, _options: unknown, handler: (...args: any[]) => Promise<unknown>) => {
      calls.push(`start:${name}`)
      await Promise.resolve()
      registeredHandlers.set(name, handler)
      calls.push(`end:${name}`)
    })

    const first = new FirstWorker()
    const second = new SecondWorker()
    const explorer = createExplorer([first, second], mqWork)
    vi.spyOn(Logger.prototype, "log").mockImplementation(() => {})

    await explorer.onApplicationBootstrap()

    expect(calls).toEqual(["start:queue.first", "end:queue.first", "start:queue.second", "end:queue.second"])
    expect(mqWork).toHaveBeenCalledTimes(2)
    expect(mqWork).toHaveBeenNthCalledWith(1, "queue.first", { batchSize: 2 }, expect.any(Function))
    expect(mqWork).toHaveBeenNthCalledWith(2, "queue.second", {}, expect.any(Function))

    const result = await registeredHandlers.get("queue.first")?.([{ id: "job-1", data: { value: "ok" } }])
    expect(result).toBe("first-instance:ok")
  })

  it("deduplicates aliased providers wrapping the same instance", async () => {
    const queue = defineQueue<{ id: string }>("queue.dedupe")

    class SharedWorker {
      @MQWork(queue)
      async handle(jobs: Job<{ id: string }>[]) {
        return jobs.length
      }
    }

    const mqWork = vi.fn(async () => {})
    const sharedInstance = new SharedWorker()
    const explorer = createExplorer([sharedInstance, sharedInstance], mqWork)
    vi.spyOn(Logger.prototype, "log").mockImplementation(() => {})

    await explorer.onApplicationBootstrap()

    expect(mqWork).toHaveBeenCalledTimes(1)
  })

  it("logs, invokes onError with worker context, and rethrows when a handler rejects", async () => {
    const queue = defineQueue<{ id: string }>("queue.fail")
    const failure = new Error("boom")
    let capturedHandler: ((...args: any[]) => Promise<unknown>) | undefined

    class FailingWorker {
      @MQWork(queue)
      async handle() {
        throw failure
      }
    }

    const mqWork = vi.fn(async (_name: string, _options: unknown, handler: (...args: any[]) => Promise<unknown>) => {
      capturedHandler = handler
    })
    const onError = vi.fn<MQErrorHandler>()
    const errorSpy = vi.spyOn(Logger.prototype, "error").mockImplementation(() => {})
    vi.spyOn(Logger.prototype, "log").mockImplementation(() => {})

    const explorer = createExplorer([new FailingWorker()], mqWork, onError)
    await explorer.onApplicationBootstrap()

    await expect(capturedHandler?.([{ id: "j-1" }, { id: "j-2" }])).rejects.toThrow(failure)

    expect(errorSpy).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledWith(failure, {
      source: "worker",
      queue: "queue.fail",
      jobIds: ["j-1", "j-2"],
    })
  })
})
