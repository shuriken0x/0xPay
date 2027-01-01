import { type CanActivate, type ExecutionContext, Injectable } from "@nestjs/common"
import type { Request } from "express"
import { ProjectsService } from "./projects.service"

@Injectable()
export class ProjectGuard implements CanActivate {
  constructor(protected readonly projectsService: ProjectsService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>()
    req.project = await this.projectsService.authenticateBasicHeader(req.header("authorization"))
    return true
  }
}
