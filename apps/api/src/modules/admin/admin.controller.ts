import { Body, Controller, Get, Param, Patch, Post, Put, Query } from "@nestjs/common"
import { Blockchain, FiatCurrency, OrderValue, Token, type UserPayload } from "@share"
import {
  ChargeInvoiceStatus,
  DepositStatus,
  LedgerAccountKind,
  LedgerTxType,
  TransferStage,
  WebhookStatus,
  WebhookType,
} from "@share/entities"
import { webhookSettingsSchema } from "@share/schemas"
import { z } from "zod"
import { AdminOnly, GetUser } from "../auth"
import { ChainsBootstrapService } from "../chains/chains-bootstrap.service"
import { BlockIndexerService } from "../deposits"
import { ForwardingService } from "../treasury"
import { WebhooksService } from "../webhooks"
import { AdminService } from "./admin.service"

const overviewQuerySchema = z.object({
  currency: z.enum(FiatCurrency).default(FiatCurrency.USD),
})

const baseListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(128).optional(),
  sortField: z.string().trim().max(64).optional(),
  sortOrder: z.enum(OrderValue).optional(),
})

const invoicesQuerySchema = baseListQuerySchema.extend({
  status: z.enum(ChargeInvoiceStatus).optional(),
  blockchain: z.enum(Blockchain).optional(),
  token: z.enum(Token).optional(),
})

const depositsQuerySchema = baseListQuerySchema.extend({
  status: z.enum(DepositStatus).optional(),
  blockchain: z.enum(Blockchain).optional(),
  token: z.enum(Token).optional(),
})

const ledgerAccountsQuerySchema = baseListQuerySchema.extend({
  kind: z.enum(LedgerAccountKind).optional(),
  blockchain: z.enum(Blockchain).optional(),
  token: z.enum(Token).optional(),
})

const ledgerTxQuerySchema = baseListQuerySchema.extend({
  type: z.enum(LedgerTxType).optional(),
})

const webhooksQuerySchema = baseListQuerySchema.extend({
  status: z.enum(WebhookStatus).optional(),
  type: z.enum(WebhookType).optional(),
})

const treasuryQuerySchema = baseListQuerySchema.extend({
  stage: z.enum(TransferStage).optional(),
  blockchain: z.enum(Blockchain).optional(),
})

const createProjectSchema = z.object({
  name: z.string().trim().min(1).max(64),
  tolerancePercent: z.number().min(0).max(50).optional(),
  minPriceInUsd: z.number().min(0).optional(),
})

const updateProjectSchema = z.object({
  name: z.string().trim().min(1).max(64).optional(),
  tolerancePercent: z.number().min(0).max(50).optional(),
  minPriceInUsd: z.number().min(0).optional(),
  webhook: webhookSettingsSchema.optional(),
  rotateSecret: z.boolean().optional(),
})

const testWebhookSchema = z.object({
  type: z.enum(WebhookType),
})

const forwardingRuleSchema = z.object({
  enabled: z.boolean(),
  minWalletBalanceInUsd: z.string().regex(/^\d+(\.\d+)?$/),
  minTotalBalanceInUsd: z.string().regex(/^\d+(\.\d+)?$/),
  maxFeePercent: z.number().min(0).max(100).optional(),
})

const treasurySettingsSchema = z.object({
  coldWallets: z.partialRecord(z.enum(Blockchain), z.string().trim().max(255)).optional(),
  forwarding: z.partialRecord(z.enum(Blockchain), z.partialRecord(z.enum(Token), forwardingRuleSchema)).optional(),
})

const rescanRangeSchema = z
  .object({
    blockchain: z.enum(Blockchain),
    fromHeight: z.coerce.number().int().min(0),
    toHeight: z.coerce.number().int().min(0),
  })
  .refine((d) => d.toHeight >= d.fromHeight && d.toHeight - d.fromHeight <= 500, {
    message: "Block range must be valid and at most 500 blocks wide",
  })

const uuidParamSchema = z.object({ id: z.uuid() })

@AdminOnly()
@Controller("admin")
export class AdminController {
  constructor(
    protected readonly adminService: AdminService,
    protected readonly webhooksService: WebhooksService,
    protected readonly forwardingService: ForwardingService,
    protected readonly chainsBootstrap: ChainsBootstrapService,
    protected readonly blockIndexer: BlockIndexerService,
  ) {}

  @Get("overview")
  getOverview(@Query({ schema: overviewQuerySchema }) query: z.output<typeof overviewQuerySchema>) {
    return this.adminService.getOverview(query.currency)
  }

  @Get("projects")
  listProjects(@Query({ schema: baseListQuerySchema }) query: z.output<typeof baseListQuerySchema>) {
    return this.adminService.listProjects(query)
  }

  @Get("projects/:id")
  getProject(@Param({ schema: uuidParamSchema }) params: z.output<typeof uuidParamSchema>) {
    return this.adminService.getProject(params.id)
  }

  @Post("projects")
  createProject(
    @Body({ schema: createProjectSchema }) dto: z.output<typeof createProjectSchema>,
    @GetUser() user: UserPayload,
  ) {
    return this.adminService.createProject({
      ...dto,
      userId: BigInt(user.id),
    })
  }

  @Patch("projects/:id")
  updateProject(
    @Param({ schema: uuidParamSchema }) params: z.output<typeof uuidParamSchema>,
    @Body({ schema: updateProjectSchema }) dto: z.output<typeof updateProjectSchema>,
  ) {
    return this.adminService.updateProject(params.id, dto)
  }

  @Post("projects/:id/test-webhook")
  testProjectWebhook(
    @Param({ schema: uuidParamSchema }) params: z.output<typeof uuidParamSchema>,
    @Body({ schema: testWebhookSchema }) dto: z.output<typeof testWebhookSchema>,
  ) {
    return this.webhooksService.sendTestWebhook(params.id, dto.type)
  }

  @Get("invoices")
  listInvoices(@Query({ schema: invoicesQuerySchema }) query: z.output<typeof invoicesQuerySchema>) {
    return this.adminService.listInvoices(query)
  }

  @Get("charges")
  listCharges(@Query({ schema: baseListQuerySchema }) query: z.output<typeof baseListQuerySchema>) {
    return this.adminService.listCharges(query)
  }

  @Get("deposits")
  listDeposits(@Query({ schema: depositsQuerySchema }) query: z.output<typeof depositsQuerySchema>) {
    return this.adminService.listDeposits(query)
  }

  @Get("ledger/accounts")
  listLedgerAccounts(@Query({ schema: ledgerAccountsQuerySchema }) query: z.output<typeof ledgerAccountsQuerySchema>) {
    return this.adminService.listLedgerAccounts(query)
  }

  @Get("ledger/transactions")
  listLedgerTransactions(@Query({ schema: ledgerTxQuerySchema }) query: z.output<typeof ledgerTxQuerySchema>) {
    return this.adminService.listLedgerTransactions(query)
  }

  @Get("webhooks")
  listWebhooks(@Query({ schema: webhooksQuerySchema }) query: z.output<typeof webhooksQuerySchema>) {
    return this.adminService.listWebhooks(query)
  }

  @Get("webhooks/:id/deliveries")
  listWebhookDeliveries(@Param({ schema: uuidParamSchema }) params: z.output<typeof uuidParamSchema>) {
    return this.adminService.listWebhookDeliveries(params.id)
  }

  @Post("webhooks/:id/replay")
  replayWebhook(@Param({ schema: uuidParamSchema }) params: z.output<typeof uuidParamSchema>) {
    return this.webhooksService.replayWebhook(params.id)
  }

  @Get("treasury/settings")
  getTreasurySettings(@GetUser() user: UserPayload) {
    return this.forwardingService.getSettings(BigInt(user.id))
  }

  @Put("treasury/settings")
  saveTreasurySettings(
    @GetUser() user: UserPayload,
    @Body({ schema: treasurySettingsSchema }) dto: z.output<typeof treasurySettingsSchema>,
  ) {
    return this.forwardingService.saveSettings(BigInt(user.id), dto)
  }

  @Post("treasury/run-forwarding")
  runForwarding(@GetUser() user: UserPayload) {
    return this.forwardingService.runForwardingCycle(BigInt(user.id))
  }

  @Get("treasury/energy-fundings")
  listEnergyFundings(@Query({ schema: treasuryQuerySchema }) query: z.output<typeof treasuryQuerySchema>) {
    return this.adminService.listEnergyFundings(query)
  }

  @Get("treasury/withdrawals")
  listWithdrawals(@Query({ schema: treasuryQuerySchema }) query: z.output<typeof treasuryQuerySchema>) {
    return this.adminService.listWithdrawals(query)
  }

  @Get("networks")
  listNetworks() {
    return this.chainsBootstrap.getNetworksStatus()
  }

  @Post("networks/rescan")
  rescanNetwork(@Body({ schema: rescanRangeSchema }) dto: z.output<typeof rescanRangeSchema>) {
    return this.blockIndexer.rescanRange(dto.blockchain, dto.fromHeight, dto.toHeight)
  }
}
