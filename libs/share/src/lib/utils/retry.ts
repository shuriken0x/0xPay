import ms from "ms"
import _retry from "retry"

export function retry<F extends (...args: any[]) => Promise<any>>(
  func: F,
  options: Partial<_retry.OperationOptions> & {
    retryWhen: (e: unknown) => boolean | undefined
    onRetry?: (attempt: number, error: unknown) => void | Promise<void>
  },
) {
  return new Promise<Awaited<ReturnType<F>>>((resolve, reject) => {
    const { retryWhen, onRetry } = options
    const operation = _retry.operation({
      retries: 10,
      factor: 2,
      minTimeout: ms("50ms"),
      maxTimeout: ms("1s"),
      randomize: true, // jitter
      forever: false,
      maxRetryTime: ms("5m"),

      unref: false,
      ...options,
    })

    operation.attempt(async (attempt) => {
      try {
        const data = await func()
        resolve(data)
      } catch (e: unknown) {
        if (retryWhen(e)) {
          if (operation.retry(e as Error)) {
            if (typeof onRetry !== "undefined") {
              void onRetry(attempt, e as Error)
            }
            return
          }
        }
        // operation.errors()
        reject(e as Error)
      }
    })
  })
}
