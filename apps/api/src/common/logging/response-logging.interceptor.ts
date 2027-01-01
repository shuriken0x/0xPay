import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from "@nestjs/common"
import { Response } from "express"
import { Observable, tap } from "rxjs"

@Injectable()
export class ResponseLoggingInterceptor implements NestInterceptor {
  protected logger = new Logger("HTTP")

  // constructor(protected cls: ClsService) {}

  public intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const ctx = context.switchToHttp()
    const response = ctx.getResponse<Response>()

    return next.handle().pipe(
      tap(() => {
        if (response.statusCode === 201) {
          response.status(200)
        }
        return
        // this.logger.debug({
        //   message: `Response ${req.method} ${path} ${response.statusCode}`,
        //   method: req.method,
        //   path: path,
        //   traceId: this.cls.get("traceId"),
        //   userId: get(req, "payload.id"),
        //   body: data,
        // })
      }),
    )
  }
}
