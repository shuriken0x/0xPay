import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from "@nestjs/common"
import type { Response } from "express"
import { map, Observable } from "rxjs"

/**
 * Nest sends a `null` result as an empty body, which a JSON client cannot parse back to `null`.
 * A handler that returns `null` is sent as the JSON literal `null` with the JSON content type instead.
 */
@Injectable()
export class NullJsonInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(
      map((value) => {
        if (value !== null) {
          return value
        }

        // A string body goes through res.send(), which labels it text/html unless a type is already set
        context.switchToHttp().getResponse<Response>().type("application/json")
        return "null"
      }),
    )
  }
}
