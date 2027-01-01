import { Module } from "@nestjs/common"
import { LedgerModule } from "../ledger"
import { EnergyFundingService } from "./energy-funding.service"
import { ForwardingService } from "./forwarding.service"
import { TreasurySchedulerService } from "./treasury-scheduler.service"
import { WithdrawalsService } from "./withdrawals.service"

@Module({
  imports: [LedgerModule],
  providers: [EnergyFundingService, WithdrawalsService, ForwardingService, TreasurySchedulerService],
  exports: [EnergyFundingService, WithdrawalsService, ForwardingService, TreasurySchedulerService],
})
export class TreasuryModule {}
