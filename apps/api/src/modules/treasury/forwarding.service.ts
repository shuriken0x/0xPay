import { ChainAdapterRegistry } from "@chains"
import { Injectable, Logger } from "@nestjs/common"
import { type Blockchain, FiatCurrency, type Token, TokenService } from "@share"
import {
  charges,
  chargeWallets,
  energyFundings,
  energyFundingTransfers,
  ledgerAccounts,
  userSettings,
  type UserSettingsData,
  withdrawals,
  withdrawalTransfers,
} from "@share/db/schema"
import { LedgerAccountKind, TransferExecutionStatus } from "@share/entities"
import { Numeric } from "@share/numeric"
import { and, desc, eq, gt, inArray, isNotNull, notInArray } from "drizzle-orm"
import { DatabaseService } from "../../db/database.service"
import { CurrencyConverterService } from "../currency-converter/currency-converter.module"
import { EnergyFundingService } from "./energy-funding.service"
import { WithdrawalsService } from "./withdrawals.service"

export interface WalletBalanceCandidate {
  readonly walletId: bigint
  readonly balanceMinor: bigint
}

export interface ForwardingEvaluationResult {
  readonly triggered: boolean
  readonly totalBalanceUsd: Numeric
  readonly eligibleWalletIds: bigint[]
}

export interface ForwardingCycleAction {
  readonly blockchain: Blockchain
  readonly token: Token
  readonly mode: "energy_funding" | "direct_sweep" | "skipped"
  readonly walletCount: number
  readonly reason?: string
}

/**
 * Evaluates both forwarding trigger conditions simultaneously (matching 0xPay-docs):
 * 1. Aggregated total balance for `(token, blockchain)` >= `minTotalBalanceInUsd`
 * 2. Each included wallet individually >= `minWalletBalanceInUsd`
 */
export function evaluateForwardingEligibility(params: {
  wallets: readonly WalletBalanceCandidate[]
  blockchain: Blockchain
  token: Token
  usdPricePerToken: Numeric
  minWalletBalanceInUsd: string | Numeric
  minTotalBalanceInUsd: string | Numeric
}): ForwardingEvaluationResult {
  const minWalletUsd = new Numeric(params.minWalletBalanceInUsd)
  const minTotalUsd = new Numeric(params.minTotalBalanceInUsd)

  let totalUsd = new Numeric(0)
  const eligibleWalletIds: bigint[] = []

  for (const wallet of params.wallets) {
    if (wallet.balanceMinor <= 0n) continue
    const decimalAmount = TokenService.fromMinorUnits(wallet.balanceMinor, {
      token: params.token,
      blockchain: params.blockchain,
    })
    const walletUsd = decimalAmount.mul(params.usdPricePerToken)
    totalUsd = totalUsd.plus(walletUsd)
    if (walletUsd.gte(minWalletUsd)) {
      eligibleWalletIds.push(wallet.walletId)
    }
  }

  const triggered = totalUsd.gte(minTotalUsd) && eligibleWalletIds.length > 0
  return {
    triggered,
    totalBalanceUsd: totalUsd,
    eligibleWalletIds: triggered ? eligibleWalletIds : [],
  }
}

@Injectable()
export class ForwardingService {
  protected readonly logger = new Logger(ForwardingService.name)

  constructor(
    protected readonly database: DatabaseService,
    protected readonly currencyConverter: CurrencyConverterService,
    protected readonly chainRegistry: ChainAdapterRegistry,
    protected readonly energyFundingService: EnergyFundingService,
    protected readonly withdrawalsService: WithdrawalsService,
  ) {}

  evaluate(params: {
    wallets: readonly WalletBalanceCandidate[]
    blockchain: Blockchain
    token: Token
    minWalletBalanceInUsd: string
    minTotalBalanceInUsd: string
  }): ForwardingEvaluationResult {
    const usdPricePerToken = this.currencyConverter.getPrice(params.token, FiatCurrency.USD)
    return evaluateForwardingEligibility({
      ...params,
      usdPricePerToken,
    })
  }

  async getSettings(userId: bigint): Promise<UserSettingsData> {
    const [row] = await this.database.db.select().from(userSettings).where(eq(userSettings.userId, userId)).limit(1)
    return row?.data ?? {}
  }

  async saveSettings(userId: bigint, data: UserSettingsData): Promise<UserSettingsData> {
    const [row] = await this.database.db
      .insert(userSettings)
      .values({ userId, data, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: userSettings.userId,
        set: { data, updatedAt: new Date() },
      })
      .returning()
    return row.data
  }

  /**
   * Evaluates every enabled forwarding rule for `userId`, then triggers either
   * delta Energy Funding (for non-native tokens on gas-requiring chains) or direct Sweep.
   */
  async runForwardingCycle(userId: bigint): Promise<ForwardingCycleAction[]> {
    const settings = await this.getSettings(userId)
    const forwardingConfig = settings.forwarding ?? {}
    const coldWallets = settings.coldWallets ?? {}
    const actions: ForwardingCycleAction[] = []

    for (const [chainKey, tokenRules] of Object.entries(forwardingConfig)) {
      const blockchain = chainKey as Blockchain
      const coldWallet = coldWallets[blockchain]
      if (!tokenRules || !coldWallet) continue

      const adapter = this.chainRegistry.get(blockchain)
      if (!adapter) {
        for (const tokenKey of Object.keys(tokenRules)) {
          actions.push({
            blockchain,
            token: tokenKey as Token,
            mode: "skipped",
            walletCount: 0,
            reason: "ChainAdapter not registered",
          })
        }
        continue
      }

      for (const [tokenKey, rule] of Object.entries(tokenRules)) {
        if (!rule?.enabled) continue
        const token = tokenKey as Token

        const activeStatuses = [
          TransferExecutionStatus.Planned,
          TransferExecutionStatus.TransactionCreated,
          TransferExecutionStatus.Broadcasted,
        ]

        const [walletRows, busyEnergyRows, busySweepRows] = await Promise.all([
          this.database.db
            .select({
              walletId: ledgerAccounts.walletId,
              balanceMinor: ledgerAccounts.balanceMinor,
            })
            .from(ledgerAccounts)
            .where(
              and(
                eq(ledgerAccounts.userId, userId),
                eq(ledgerAccounts.kind, LedgerAccountKind.WalletDeposit),
                eq(ledgerAccounts.blockchain, blockchain),
                eq(ledgerAccounts.token, token),
                isNotNull(ledgerAccounts.walletId),
                gt(ledgerAccounts.balanceMinor, "0"),
              ),
            ),
          this.database.db
            .select({ walletId: energyFundingTransfers.targetWalletId })
            .from(energyFundingTransfers)
            .innerJoin(energyFundings, eq(energyFundings.id, energyFundingTransfers.fundingId))
            .where(
              and(
                eq(energyFundings.userId, userId),
                eq(energyFundings.blockchain, blockchain),
                inArray(energyFundingTransfers.status, activeStatuses),
              ),
            ),
          this.database.db
            .select({ walletId: withdrawalTransfers.walletId })
            .from(withdrawalTransfers)
            .innerJoin(withdrawals, eq(withdrawals.id, withdrawalTransfers.withdrawalId))
            .where(
              and(
                eq(withdrawals.userId, userId),
                eq(withdrawals.blockchain, blockchain),
                eq(withdrawals.token, token),
                inArray(withdrawalTransfers.status, activeStatuses),
              ),
            ),
        ])

        const busyWalletIds = new Set<bigint>([
          ...busyEnergyRows.map((r) => r.walletId),
          ...busySweepRows.map((r) => r.walletId),
        ])

        const candidates: WalletBalanceCandidate[] = walletRows
          .filter(
            (r): r is { walletId: bigint; balanceMinor: string } =>
              r.walletId !== null && !busyWalletIds.has(r.walletId),
          )
          .map((r) => ({ walletId: r.walletId, balanceMinor: BigInt(r.balanceMinor) }))

        const evaluation = this.evaluate({
          wallets: candidates,
          blockchain,
          token,
          minWalletBalanceInUsd: rule.minWalletBalanceInUsd,
          minTotalBalanceInUsd: rule.minTotalBalanceInUsd,
        })

        if (!evaluation.triggered) {
          actions.push({
            blockchain,
            token,
            mode: "skipped",
            walletCount: 0,
            reason: "Below forwarding thresholds",
          })
          continue
        }

        const isNative = TokenService.isNativeToken(token, blockchain)
        if (!isNative && adapter.capabilities.requiresEnergyFunding) {
          const nativeToken = TokenService.getNativeToken(blockchain)
          // Prioritize dedicated special/main gas tank wallets, then highest native balance,
          // and never pick one of the target wallets being funded as its own gas tank.
          const [gasAccount] = await this.database.db
            .select({ walletId: ledgerAccounts.walletId })
            .from(ledgerAccounts)
            .innerJoin(chargeWallets, eq(chargeWallets.id, ledgerAccounts.walletId))
            .innerJoin(charges, eq(charges.id, chargeWallets.chargeId))
            .where(
              and(
                eq(ledgerAccounts.userId, userId),
                eq(ledgerAccounts.kind, LedgerAccountKind.WalletDeposit),
                eq(ledgerAccounts.blockchain, blockchain),
                eq(ledgerAccounts.token, nativeToken),
                isNotNull(ledgerAccounts.walletId),
                gt(ledgerAccounts.balanceMinor, "0"),
                notInArray(ledgerAccounts.walletId, evaluation.eligibleWalletIds),
              ),
            )
            .orderBy(desc(charges.special), desc(ledgerAccounts.balanceMinor))
            .limit(1)

          if (!gasAccount?.walletId) {
            actions.push({
              blockchain,
              token,
              mode: "skipped",
              walletCount: evaluation.eligibleWalletIds.length,
              reason: `No funded ${nativeToken} gas tank wallet available`,
            })
            continue
          }

          const [sampleWallet] = await this.database.db
            .select()
            .from(chargeWallets)
            .where(eq(chargeWallets.id, evaluation.eligibleWalletIds[0]))
            .limit(1)

          if (!sampleWallet?.address) continue

          const feeEst = await adapter.estimateFee({
            from: sampleWallet.address,
            to: coldWallet,
            token,
            amountMinor: candidates.find((c) => c.walletId === sampleWallet.id)?.balanceMinor ?? 1n,
          })

          const plan = await this.energyFundingService.planDeltaTopUp({
            userId,
            mainWalletId: gasAccount.walletId,
            blockchain,
            token,
            targetWalletIds: evaluation.eligibleWalletIds,
            requiredNativeGasMinor: (feeEst.feeMinor * 12_500n) / 10_000n,
            recipient: coldWallet,
            minWalletBalanceInUsd: rule.minWalletBalanceInUsd,
            maxFeePercent: rule.maxFeePercent,
            startWithdrawalProcess: true,
          })

          if (plan.transferIds.length > 0) {
            actions.push({
              blockchain,
              token,
              mode: "energy_funding",
              walletCount: plan.transferIds.length,
            })
          } else {
            await this.withdrawalsService.createSweep({
              userId,
              blockchain,
              token,
              recipient: coldWallet,
              walletIds: evaluation.eligibleWalletIds,
              maxFeePercent: rule.maxFeePercent,
            })
            actions.push({
              blockchain,
              token,
              mode: "direct_sweep",
              walletCount: evaluation.eligibleWalletIds.length,
            })
          }
        } else {
          await this.withdrawalsService.createSweep({
            userId,
            blockchain,
            token,
            recipient: coldWallet,
            walletIds: evaluation.eligibleWalletIds,
            maxFeePercent: rule.maxFeePercent,
          })
          actions.push({
            blockchain,
            token,
            mode: "direct_sweep",
            walletCount: evaluation.eligibleWalletIds.length,
          })
        }
      }
    }

    return actions
  }
}
