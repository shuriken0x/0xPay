import { createParamDecorator, type ExecutionContext } from "@nestjs/common"
import type { Request } from "express"
import type { AuthenticatedProject } from "./project.types"

export const GetProject = createParamDecorator((_data: unknown, ctx: ExecutionContext): AuthenticatedProject => {
  const req = ctx.switchToHttp().getRequest<Request>()
  if (!req.project) {
    throw new Error("GetProject used without ProjectGuard")
  }
  return req.project
})
