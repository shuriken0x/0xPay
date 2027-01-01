import { WsException as NestWsException } from "@nestjs/websockets"
import { ErrorCode } from "@share"

export class WsException extends NestWsException {
  public readonly data: { errorCode: ErrorCode }

  constructor(
    public readonly errorCode: ErrorCode,
    message: string = errorCode,
  ) {
    super({ errorCode, message })
    this.data = { errorCode }
  }
}
