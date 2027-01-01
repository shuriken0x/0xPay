import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common"
import { ErrorCode } from "@share"
import type { Request } from "express"
import { APIException } from "../../../common/api"

/** Requires a valid JWT Bearer access token (`req.payload` set by `AuthMiddleware`). */
@Injectable()
export class AuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>()
    if (!req.payload) {
      throw new APIException(ErrorCode.UNAUTHORIZED, "Authentication required")
    }
    return true
  }
}
