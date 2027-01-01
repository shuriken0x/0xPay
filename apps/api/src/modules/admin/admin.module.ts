import { Module } from "@nestjs/common"
import { DepositsModule } from "../deposits"
import { LedgerModule } from "../ledger"
import { ProjectsModule } from "../projects"
import { TreasuryModule } from "../treasury"
import { WebhooksModule } from "../webhooks"
import { AdminController } from "./admin.controller"
import { AdminService } from "./admin.service"

@Module({
  imports: [LedgerModule, ProjectsModule, DepositsModule, TreasuryModule, WebhooksModule],
  controllers: [AdminController],
  providers: [AdminService],
  exports: [AdminService],
})
export class AdminModule {}
