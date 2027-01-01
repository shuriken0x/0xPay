import { WorkOptions } from "pg-boss"

export interface MQWorkerMetadata {
  name: string
  options?: WorkOptions
}

export type MQErrorContext = {
  source: "boss" | "worker"
  queue?: string
  jobIds?: string[]
}

export type MQErrorHandler = (error: unknown, context: MQErrorContext) => void
