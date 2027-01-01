import { SetMetadata } from "@nestjs/common"
import type { Job, WorkOptions } from "pg-boss"
import { MQ_WORK_METADATA } from "./mq.consts"
import type { MQWorkerMetadata } from "./mq.interfaces"
import type { Queue } from "./mq.queue"

export function MQWork<T>(queue: Queue<T>, options: WorkOptions = {}) {
  const metadata: MQWorkerMetadata = { name: queue.name, options }
  const set = SetMetadata(MQ_WORK_METADATA, metadata)

  // The generic makes a handler with a different payload type fail to compile
  return <F extends (jobs: Job<T>[]) => Promise<unknown>>(
    target: object,
    key: string | symbol,
    descriptor: TypedPropertyDescriptor<F>,
  ) => {
    set(target, key, descriptor)
  }
}
