import { Injectable, NestMiddleware } from "@nestjs/common"
import type { NextFunction, Request, Response } from "express"
import { randomUUID } from "node:crypto"

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/

/** Attach a bounded correlation identifier to every HTTP request and response. */
@Injectable()
export class RequestIdMiddleware implements NestMiddleware {
  use(req: Request, response: Response, next: NextFunction) {
    const requestedId = req.header("x-request-id")
    const traceId = requestedId && REQUEST_ID_PATTERN.test(requestedId) ? requestedId : randomUUID()

    req.traceId = traceId
    response.setHeader("x-request-id", traceId)
    next()
  }
}
