import { Body, Controller, Get, Headers, Post, Query, UseGuards } from "@nestjs/common"
import {
  type ChargeResponse,
  type CreateChargeInput,
  createChargeSchema,
  type RetrieveByIdInput,
  retrieveByIdSchema,
} from "@share/schemas"
import { type AuthenticatedProject, GetProject, ProjectGuard, ProjectsService } from "../projects"
import { ChargesService } from "./charges.service"

@Controller("charge")
export class ChargesController {
  constructor(
    protected readonly chargesService: ChargesService,
    protected readonly projectsService: ProjectsService,
  ) {}

  @UseGuards(ProjectGuard)
  @Post("create")
  async create(
    @Body({ schema: createChargeSchema }) dto: CreateChargeInput,
    @GetProject() project: AuthenticatedProject,
    @Headers("idempotency-key") idempotencyKey?: string,
  ): Promise<ChargeResponse> {
    return this.projectsService.runIdempotent({
      projectId: project.id,
      scope: "charge:create",
      idempotencyKey,
      payload: dto,
      execute: () => this.chargesService.create(dto, project),
    })
  }

  @UseGuards(ProjectGuard)
  @Get("retrieve")
  async retrieve(
    @Query({ schema: retrieveByIdSchema }) query: RetrieveByIdInput,
    @GetProject() project: AuthenticatedProject,
  ): Promise<ChargeResponse> {
    return this.chargesService.retrieve(query.id, project)
  }
}
