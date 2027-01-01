import { Module } from "@nestjs/common"
import { InvoicesModule } from "../invoices/invoices.module"
import { LedgerModule } from "../ledger"
import { BlockIndexerService } from "./block-indexer.service"
import { DepositsService } from "./deposits.service"

@Module({
  imports: [LedgerModule, InvoicesModule],
  providers: [DepositsService, BlockIndexerService],
  exports: [DepositsService, BlockIndexerService],
})
export class DepositsModule {}
