import { createParamDecorator, type ExecutionContext, UseGuards } from "@nestjs/common"
import type { UserPayload } from "@share"
import type { Request } from "express"
import { AdminGuard } from "./guards/admin.guard"
import { AuthGuard } from "./guards/auth.guard"

/** Endpoint requires a valid JWT access token. */
export const Auth = () => UseGuards(AuthGuard)

/** Endpoint requires a valid JWT access token with `Role.Admin`. */
export const AdminOnly = () => UseGuards(AdminGuard)

/** Extracts the authenticated `UserPayload` populated by `AuthMiddleware`. */
export const GetUser = createParamDecorator((_data: unknown, ctx: ExecutionContext): UserPayload | null => {
  const req = ctx.switchToHttp().getRequest<Request>()
  return req.payload ?? null
})
