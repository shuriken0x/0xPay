export class NotImplementedError extends Error {
  constructor() {
    super()
    this.name = this.constructor.name
  }
}
