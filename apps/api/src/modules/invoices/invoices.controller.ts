import { Body, Controller, Get, Headers, Post, Query, Req, UseGuards } from "@nestjs/common"
import {
  type CreateInvoiceInput,
  createInvoiceSchema,
  type InvoiceResponse,
  type RetrieveByIdInput,
  retrieveByIdSchema,
} from "@share/schemas"
import type { Request } from "express"
import { type AuthenticatedProject, GetProject, ProjectGuard, ProjectsService } from "../projects"
import { InvoicesService } from "./invoices.service"

@Controller("invoice")
export class InvoicesController {
  constructor(
    protected readonly invoicesService: InvoicesService,
    protected readonly projectsService: ProjectsService,
  ) {}

  @UseGuards(ProjectGuard)
  @Post("create")
  async create(
    @Body({ schema: createInvoiceSchema }) dto: CreateInvoiceInput,
    @GetProject() project: AuthenticatedProject,
    @Headers("idempotency-key") idempotencyKey?: string,
  ): Promise<InvoiceResponse> {
    return this.projectsService.runIdempotent({
      projectId: project.id,
      scope: "invoice:create",
      idempotencyKey,
      payload: dto,
      execute: () => this.invoicesService.create(dto, project),
    })
  }

  /**
   * Supports both authenticated merchant requests (Basic Auth) and public hosted-checkout lookups by UUID.
   */
  @Get("retrieve")
  async retrieve(@Query({ schema: retrieveByIdSchema }) query: RetrieveByIdInput, @Req() req: Request) {
    const authHeader = req.header("authorization")
    if (authHeader) {
      const project = await this.projectsService.authenticateBasicHeader(authHeader)
      return this.invoicesService.retrieve(query.id, project.id)
    }

    return this.invoicesService.retrieve(query.id)
  }
}
