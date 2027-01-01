import { ExecutionContext, Injectable } from "@nestjs/common"
import { ErrorCode } from "@share"
import { Role } from "@share/entities"
import type { Request } from "express"
import { APIException } from "../../../common/api"
import { AuthGuard } from "./auth.guard"

/** Requires a valid JWT Bearer access token belonging to an administrator (`Role.Admin`). */
@Injectable()
export class AdminGuard extends AuthGuard {
  override canActivate(context: ExecutionContext): boolean {
    super.canActivate(context)
    const req = context.switchToHttp().getRequest<Request>()
    if (req.payload?.role !== Role.Admin) {
      throw new APIException(ErrorCode.ACCESS_DENIED, "Admin privileges required")
    }
    return true
  }
}
