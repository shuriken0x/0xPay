import { ExecutionContext, Injectable } from "@nestjs/common"
import { ThrottlerGuard, type ThrottlerLimitDetail } from "@nestjs/throttler"
import { ErrorCode } from "@share"
import { Env } from "@share/env"
import { Request } from "express"
import { get } from "lodash-es"
import { getClientIp } from "request-ip"
import { APIException } from "../api"

@Injectable()
export class RateLimitGuard extends ThrottlerGuard {
  async canActivate(context: ExecutionContext) {
    if (!Env.isProduction()) {
      return true
    }

    return await super.canActivate(context)
  }

  protected async getTracker(req: Request): Promise<string> {
    const id = get(req, "payload.id")
    if (id) {
      return id
    }

    return req.header("cf-connecting-ip") || getClientIp(req)!
  }

  protected async throwThrottlingException(
    context: ExecutionContext,
    throttlerLimitDetail: ThrottlerLimitDetail,
  ): Promise<void> {
    throw new APIException(ErrorCode.RATE_LIMITED, {
      wait: throttlerLimitDetail.timeToExpire * 1000,
    })
  }
}
