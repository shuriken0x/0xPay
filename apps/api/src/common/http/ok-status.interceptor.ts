import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from "@nestjs/common"
import type { Response } from "express"
import { Observable, tap } from "rxjs"

/** Nest answers a POST with 201 by default. Every successful action of this API is answered with 200. */
@Injectable()
export class OkStatusInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== "http") {
      return next.handle()
    }
    const response = context.switchToHttp().getResponse<Response | undefined>()
    if (!response) {
      return next.handle()
    }

    return next.handle().pipe(
      tap(() => {
        if (response.statusCode === 201) {
          response.status(200)
        }
      }),
    )
  }
}
