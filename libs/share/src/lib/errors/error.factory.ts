import { ErrorService } from "./error.service"

export interface ErrorMeta {
  [key: string]: unknown
}

export interface ErrorOptions<TMeta extends ErrorMeta = ErrorMeta> {
  cause?: unknown
  meta?: TMeta
}

export type BaseError<TMeta extends ErrorMeta | undefined = undefined> = Error &
  (TMeta extends undefined ? unknown : { readonly meta: TMeta }) & {
    readonly code: string
    readonly cause?: unknown
  }

export class ErrorFactory {
  public static create<TMeta extends ErrorMeta = Record<string, never>>(
    name: string,
  ): new (message?: string, options?: ErrorOptions<TMeta>) => BaseError<TMeta> {
    class GeneratedError extends Error implements BaseError {
      public readonly meta!: TMeta extends undefined ? undefined : TMeta
      public readonly code = name

      constructor(message?: string, options?: ErrorOptions<TMeta>) {
        super(message, options)
        this.name = name
        Object.setPrototypeOf(this, new.target.prototype)
        if (options?.meta) {
          ;(this as any).meta = options.meta
        }
        if (options?.cause) {
          this.cause = options.cause
        }
      }

      toJSON() {
        return ErrorService.serialize(this)
      }
    }

    Object.defineProperty(GeneratedError, "name", { value: name })
    return GeneratedError as any
  }
}
