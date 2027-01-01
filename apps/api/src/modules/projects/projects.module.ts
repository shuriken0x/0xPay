import { Global, Module } from "@nestjs/common"
import { ProjectGuard } from "./project.guard"
import { ProjectsService } from "./projects.service"

@Global()
@Module({
  providers: [ProjectsService, ProjectGuard],
  exports: [ProjectsService, ProjectGuard],
})
export class ProjectsModule {}
