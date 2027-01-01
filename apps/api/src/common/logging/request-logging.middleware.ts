import { Injectable, Logger, NestMiddleware } from "@nestjs/common"
import { NextFunction, Request, Response } from "express"

@Injectable()
export class RequestLoggingMiddleware implements NestMiddleware {
  protected logger = new Logger("HTTP")

  // constructor(protected cls: ClsService) {}

  async use(req: Request, res: Response, next: NextFunction) {
    next()
    // const traceId = req.header("x-trace-id") || randomUUID()
    // this.cls.set("traceId", traceId)

    // const path = req.originalUrl
    // this.logger.debug({
    //   message: `Request ${req.method} ${path}`,
    //   method: req.method,
    //   path,
    //   traceId,
    //   ip: getClientIp(req),
    //   // userAgent: req.get("user-agent") || undefined,
    //   body: isEmpty(req.body) ? undefined : req.body,
    //   query: isEmpty(req.query) ? undefined : req.query,
    //   userId: get(req, "payload.id"),
    //   // headers: {},
    // })
    // next()
  }
}
