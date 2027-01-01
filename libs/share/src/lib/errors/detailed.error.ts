type DetailedErrorOptions = {
  message: string
  meta?: Record<string, any>
  cause?: Error
}

export class DetailedError extends Error {
  public meta: Record<string, any> | undefined
  constructor({ message, meta, cause }: DetailedErrorOptions) {
    super(message, { cause })
    this.name = this.constructor.name
    this.meta = meta
  }
}
