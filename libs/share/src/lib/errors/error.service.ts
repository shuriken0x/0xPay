import { HTTPError, TimeoutError } from "ky"
import { serializeError as baseSerializeError } from "serialize-error"

export class ErrorService {
  public static serialize(error: unknown, options: SerializeErrorOptions = {}): unknown {
    const { maxDepth = 5, stack = true, includeCauseStack = false } = options

    return this.internalSerialize(
      error,
      {
        maxDepth,
        stack: stack,
        includeCauseStack,
      },
      0,
      new WeakSet(),
    )
  }

  protected static internalSerialize(
    error: unknown,
    options: Required<SerializeErrorOptions>,
    depth: number,
    seen: WeakSet<object>,
  ): unknown {
    if (depth >= options.maxDepth) {
      return "[MaxDepthExceeded]"
    }

    if (error === null || typeof error !== "object") {
      return error
    }

    if (seen.has(error)) {
      return "[Circular]"
    }

    seen.add(error)

    if (!(error instanceof Error)) {
      return error
    }

    const serialized = baseSerializeError(error, { maxDepth: options.maxDepth }) as SerializedError

    // remove stack for nested causes
    if (depth > 0 && !options.includeCauseStack) {
      delete serialized.stack
    }

    // remove top-level stack if disabled
    if (depth === 0 && !options.stack) {
      delete serialized.stack
    }

    if (error instanceof HTTPError || error instanceof TimeoutError) {
      // Only what helps debugging: URL, method and status.
      // The request body and headers are not logged (they may contain tokens and personal data).
      serialized.http = {
        request: {
          url: error.request.url,
          method: error.request.method,
        },
        response:
          error instanceof HTTPError
            ? {
                status: error.response.status,
                statusText: error.response.statusText,
              }
            : undefined,
      }
      delete serialized.request
      delete serialized.response
      delete serialized.options
      delete serialized.data
    }

    const cause = (
      error as Error & {
        cause?: unknown
      }
    ).cause

    if (cause !== undefined) {
      serialized.cause = this.internalSerialize(cause, options, depth + 1, seen)
    }

    return serialized
  }
}

type SerializedError = {
  name?: string
  message?: string
  stack?: string
  cause?: SerializedError | unknown

  [key: string]: unknown
}

type SerializeErrorOptions = {
  maxDepth?: number

  /**
   * Include stack for top-level error
   */
  stack?: boolean

  /**
   * Include stack for nested causes
   */
  includeCauseStack?: boolean
}
