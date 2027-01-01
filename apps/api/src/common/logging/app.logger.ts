import type { LoggerService, LogLevel } from "@nestjs/common"
import { inspect } from "node:util"

type AppLoggerOptions = {
  /** Human-readable colored output (development). Production: one JSON object per line. */
  colors?: boolean
  logLevels?: LogLevel[]
}

const ALL_LEVELS: LogLevel[] = ["fatal", "error", "warn", "log", "debug", "verbose"]
const STACK_PATTERN = /\n\s+at /

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype
}

function isEmpty(value: unknown) {
  return value === undefined || value === null || (isPlainObject(value) && Object.keys(value).length === 0)
}

/**
 * Application logger: JSON lines to stdout (collected by Docker / Alloy).
 * Registered in NestFactory.create({ logger }), so every `new Logger(context)` from @nestjs/common writes through it.
 *
 * An object message is spread to the top level of the entry:
 *   this.logger.log({ message: "User created", data: { id } })
 *   -> {"timestamp":"...","level":"log","context":"UserService","message":"User created","data":{"id":"..."}}
 */
export class AppLogger implements LoggerService {
  protected levels: Set<LogLevel>

  constructor(protected readonly options: AppLoggerOptions = {}) {
    this.levels = new Set(options.logLevels ?? ALL_LEVELS)
  }

  setLogLevels(levels: LogLevel[]) {
    this.levels = new Set(levels)
  }

  log(message: unknown, ...params: unknown[]) {
    this.write("log", message, params)
  }

  error(message: unknown, ...params: unknown[]) {
    this.write("error", message, params)
  }

  warn(message: unknown, ...params: unknown[]) {
    this.write("warn", message, params)
  }

  debug(message: unknown, ...params: unknown[]) {
    this.write("debug", message, params)
  }

  verbose(message: unknown, ...params: unknown[]) {
    this.write("verbose", message, params)
  }

  fatal(message: unknown, ...params: unknown[]) {
    this.write("fatal", message, params)
  }

  protected write(level: LogLevel, message: unknown, params: unknown[]) {
    if (!this.levels.has(level)) {
      return
    }

    // Logger instances append their context as the last parameter (possibly after an `undefined` placeholder)
    const rest = params.filter((param) => param !== undefined)
    const last = rest.at(-1)
    const context = typeof last === "string" && !STACK_PATTERN.test(last) ? (rest.pop() as string) : undefined

    // logger.error(message, stack, context) — the form Nest itself uses
    const stackIndex = rest.findIndex((param) => typeof param === "string" && STACK_PATTERN.test(param))
    const stack = stackIndex >= 0 ? (rest.splice(stackIndex, 1)[0] as string) : undefined

    const body: Record<string, unknown> = isPlainObject(message)
      ? { ...message }
      : message instanceof Error
        ? { message: message.message, stack: message.stack }
        : { message }

    if (isEmpty(body.error)) {
      delete body.error
    }

    const entry: Record<string, unknown> = {
      timestamp: new Date().toISOString(),
      level,
      context,
      ...body,
      ...(stack ? { stack } : {}),
      ...(rest.length > 0 ? { params: rest } : {}),
    }

    process.stdout.write(this.format(entry) + "\n")
  }

  protected format(entry: Record<string, unknown>): string {
    if (this.options.colors) {
      return inspect(entry, { colors: true, depth: null, breakLength: Infinity, compact: true })
    }

    try {
      return JSON.stringify(entry)
    } catch {
      // Circular references and other values JSON cannot represent
      return JSON.stringify({ ...entry, message: String(entry.message), data: inspect(entry.data, { depth: 5 }) })
    }
  }
}
