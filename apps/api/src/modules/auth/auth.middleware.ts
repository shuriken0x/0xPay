import { Injectable, NestMiddleware } from "@nestjs/common"
import { ErrorCode } from "@share"
import type { NextFunction, Request, Response } from "express"
import { errors } from "jose"
import { APIException } from "../../common/api"
import { AuthTokenService } from "./auth-token.service"

const BYPASS_AUTH_PATHS = new Set([
  "/api/auth/sign-in",
  "/api/auth/sign-out",
  "/api/auth/refresh-token",
  "/api/auth/get-me-by-session",
])

/** Verifies the Bearer JWT access token and populates `req.payload` (`UserPayload | null`). */
@Injectable()
export class AuthMiddleware implements NestMiddleware {
  constructor(protected readonly tokenService: AuthTokenService) {}

  async use(req: Request, _res: Response, next: NextFunction): Promise<void> {
    const pathname = (req.originalUrl ?? req.url ?? "").split("?")[0]
    if (BYPASS_AUTH_PATHS.has(pathname)) {
      next()
      return
    }

    req.payload = null

    const token = AuthMiddleware.extractBearerToken(req)
    if (!token) {
      next()
      return
    }

    try {
      req.payload = await this.tokenService.verifySignature(token)
    } catch (error: unknown) {
      if (error instanceof errors.JWTExpired) {
        throw new APIException(ErrorCode.UNAUTHORIZED, "Access token expired")
      }
      if (error instanceof errors.JOSEError) {
        throw new APIException(ErrorCode.UNAUTHORIZED, "Invalid signature or token format")
      }
      throw new APIException(ErrorCode.UNAUTHORIZED, error instanceof Error ? error.message : "Invalid access token")
    }

    next()
  }

  protected static extractBearerToken(req: Request): string | undefined {
    const header = req.header("authorization")
    if (!header) {
      return undefined
    }
    const [scheme, token] = header.split(" ")
    if (scheme === "Bearer" && token) {
      return token
    }
    return undefined
  }
}
