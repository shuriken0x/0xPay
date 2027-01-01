import { Injectable, type NestMiddleware } from "@nestjs/common"
import { LOCALE_COOKIE_NAME, resolveLocale } from "@share/i18n"
import type { NextFunction, Request, Response } from "express"

/**
 * Resolves the effective locale for every HTTP request and attaches it to `req.locale`.
 * Priority: Accept-Language (actively set by the web client or browser) -> locale cookie -> defaultLocale.
 */
@Injectable()
export class LocaleMiddleware implements NestMiddleware {
  use(req: Request, _res: Response, next: NextFunction) {
    const cookieLocale = typeof req.cookies?.[LOCALE_COOKIE_NAME] === "string" ? req.cookies[LOCALE_COOKIE_NAME] : null
    req.locale = resolveLocale({
      acceptLanguage: req.header("accept-language"),
      cookie: cookieLocale,
    })
    next()
  }
}
