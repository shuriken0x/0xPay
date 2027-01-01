import { Blockchain, Token } from "@share"
import { charges, chargeWallets, ledgerAccounts, users } from "@share/db/schema"
import { ChargeType, LedgerAccountKind, LedgerTxType, Role } from "@share/entities"
import { eq } from "drizzle-orm"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { createTestDataSource, truncateAll, type TestDataSource } from "../../../test/helpers/data-source"
import { createDatabase, type AppDatabase } from "../../db/client"
import type { DatabaseService } from "../../db/database.service"
import { LedgerAccountCode } from "./ledger-account-code"
import { LedgerExceptions } from "./ledger.exceptions"
import { LedgerService } from "./ledger.service"

describe("LedgerService (PostgreSQL integration & concurrency)", () => {
  let dataSource: TestDataSource
  let db: AppDatabase
  let poolEnd: () => Promise<void>
  let ledger: LedgerService

  let userId: bigint
  let walletId: bigint

  beforeAll(async () => {
    dataSource = await createTestDataSource({ workerId: `ledger_${process.env.VITEST_WORKER_ID ?? "1"}` })
    const created = createDatabase({ database: dataSource.database, max: 15 })
    db = created.database
    poolEnd = () => created.pool.end()
    ledger = new LedgerService({ db } as DatabaseService)
  })

  beforeEach(async () => {
    await truncateAll(dataSource)

    const [user] = await db
      .insert(users)
      .values({ email: "merchant@0xpay.test", passwordHash: "hash", role: Role.Normal })
      .returning()
    userId = user.id

    const [charge] = await db.insert(charges).values({ type: ChargeType.Charge, userId, special: false }).returning()

    const [wallet] = await db
      .insert(chargeWallets)
      .values({
        chargeId: charge.id,
        blockchain: Blockchain.Ethereum,
        address: "0x0000000000000000000000000000000000001001",
        derivationIndex: 0,
      })
      .returning()
    walletId = wallet.id
  })

  afterAll(async () => {
    await poolEnd?.()
    await dataSource?.destroy()
  })

  it("credits deposits idempotently and reverses exactly once on reorg", async () => {
    const first = await db.transaction((tx) =>
      ledger.recordDepositConfirmation(tx, {
        depositId: "dep-1",
        walletId,
        userId,
        blockchain: Blockchain.Ethereum,
        token: Token.USDT,
        amountMinor: 500_000_000n,
        txid: "0xabc",
      }),
    )
    expect(first.idempotentHit).toBe(false)

    // Replaying exact same confirmation is a no-op
    const replay = await db.transaction((tx) =>
      ledger.recordDepositConfirmation(tx, {
        depositId: "dep-1",
        walletId,
        userId,
        blockchain: Blockchain.Ethereum,
        token: Token.USDT,
        amountMinor: 500_000_000n,
        txid: "0xabc",
      }),
    )
    expect(replay.idempotentHit).toBe(true)
    expect(replay.transaction.id).toBe(first.transaction.id)
    expect(
      await ledger.getWalletBalanceMinor(db, { walletId, blockchain: Blockchain.Ethereum, token: Token.USDT }),
    ).toBe(500_000_000n)

    // Reorg reverses the balance back to 0
    const reorg = await db.transaction((tx) =>
      ledger.recordDepositReorg(tx, { depositId: "dep-1", originalTxId: first.transaction.id }),
    )
    expect(reorg.idempotentHit).toBe(false)
    expect(reorg.transaction.reversesTxId).toBe(first.transaction.id)
    expect(
      await ledger.getWalletBalanceMinor(db, { walletId, blockchain: Blockchain.Ethereum, token: Token.USDT }),
    ).toBe(0n)

    // A second reversal with a new idempotency key is rejected
    await expect(
      db.transaction((tx) =>
        ledger.reverse(tx, {
          originalTxId: first.transaction.id,
          idempotencyKey: "deposit:reorg:dep-1:duplicate",
          type: LedgerTxType.DepositReorg,
        }),
      ),
    ).rejects.toThrow(LedgerExceptions.AlreadyReversed)

    const audit = await ledger.auditIntegrity()
    expect(audit).toEqual({
      ok: true,
      unbalancedTransactions: [],
      balanceMismatches: [],
      negativeViolations: [],
    })
  })

  it("handles multi-asset ERC-20 sweep reserve, settlement with fee refund, and failed sweep release", async () => {
    // Fund wallet with 100 USDT and 0.01 ETH gas
    await db.transaction(async (tx) => {
      await ledger.recordDepositConfirmation(tx, {
        depositId: "dep-usdt",
        walletId,
        userId,
        blockchain: Blockchain.Ethereum,
        token: Token.USDT,
        amountMinor: 100_000_000n,
        txid: "0x1",
      })
      await ledger.recordDepositConfirmation(tx, {
        depositId: "dep-eth",
        walletId,
        userId,
        blockchain: Blockchain.Ethereum,
        token: Token.ETH,
        amountMinor: 10_000_000_000_000_000n,
        txid: "0x2",
      })
    })

    // Reserve 100 USDT + 0.002 ETH estimated fee
    const reserve = await db.transaction((tx) =>
      ledger.reserveSweep(tx, {
        transferId: "sweep-1",
        walletId,
        userId,
        blockchain: Blockchain.Ethereum,
        token: Token.USDT,
        amountMinor: 100_000_000n,
        estimatedFeeMinor: 2_000_000_000_000_000n,
      }),
    )
    expect(reserve.idempotentHit).toBe(false)
    expect(
      await ledger.getWalletBalanceMinor(db, { walletId, blockchain: Blockchain.Ethereum, token: Token.USDT }),
    ).toBe(0n)
    expect(
      await ledger.getWalletBalanceMinor(db, { walletId, blockchain: Blockchain.Ethereum, token: Token.ETH }),
    ).toBe(8_000_000_000_000_000n)

    // Settle with actual fee 0.0012 ETH -> 0.0008 ETH refunded back to wallet
    await db.transaction((tx) =>
      ledger.settleSweep(tx, {
        transferId: "sweep-1",
        walletId,
        userId,
        blockchain: Blockchain.Ethereum,
        token: Token.USDT,
        amountMinor: 100_000_000n,
        estimatedFeeMinor: 2_000_000_000_000_000n,
        actualFeeMinor: 1_200_000_000_000_000n,
        txid: "0xsettled",
      }),
    )

    expect(
      await ledger.getWalletBalanceMinor(db, { walletId, blockchain: Blockchain.Ethereum, token: Token.USDT }),
    ).toBe(0n)
    expect(
      await ledger.getWalletBalanceMinor(db, { walletId, blockchain: Blockchain.Ethereum, token: Token.ETH }),
    ).toBe(8_800_000_000_000_000n)

    const [clearingUsdt] = await db
      .select()
      .from(ledgerAccounts)
      .where(eq(ledgerAccounts.code, LedgerAccountCode.clearingSweep(Blockchain.Ethereum, Token.USDT)))
    const [clearingEth] = await db
      .select()
      .from(ledgerAccounts)
      .where(eq(ledgerAccounts.code, LedgerAccountCode.clearingSweep(Blockchain.Ethereum, Token.ETH)))
    const [expenseEth] = await db
      .select()
      .from(ledgerAccounts)
      .where(eq(ledgerAccounts.code, LedgerAccountCode.expenseNetworkFee(Blockchain.Ethereum, Token.ETH)))

    expect(BigInt(clearingUsdt.balanceMinor)).toBe(0n)
    expect(BigInt(clearingEth.balanceMinor)).toBe(0n)
    expect(BigInt(expenseEth.balanceMinor)).toBe(1_200_000_000_000_000n)

    // Reserve a second sweep of 0.005 ETH and release it upon failure
    await db.transaction((tx) =>
      ledger.reserveSweep(tx, {
        transferId: "sweep-2",
        walletId,
        userId,
        blockchain: Blockchain.Ethereum,
        token: Token.ETH,
        amountMinor: 4_000_000_000_000_000n,
        estimatedFeeMinor: 1_000_000_000_000_000n,
      }),
    )
    expect(
      await ledger.getWalletBalanceMinor(db, { walletId, blockchain: Blockchain.Ethereum, token: Token.ETH }),
    ).toBe(3_800_000_000_000_000n)

    await db.transaction((tx) => ledger.releaseSweep(tx, { transferId: "sweep-2" }))
    expect(
      await ledger.getWalletBalanceMinor(db, { walletId, blockchain: Blockchain.Ethereum, token: Token.ETH }),
    ).toBe(8_800_000_000_000_000n)

    const audit = await ledger.auditIntegrity()
    expect(audit.ok).toBe(true)
  })

  it("prevents double-spend under 10 concurrent sweep reservations competing for the same wallet", async () => {
    await db.transaction((tx) =>
      ledger.recordDepositConfirmation(tx, {
        depositId: "dep-race",
        walletId,
        userId,
        blockchain: Blockchain.Ethereum,
        token: Token.ETH,
        amountMinor: 1_000n,
        txid: "0xrace",
      }),
    )

    // 10 concurrent attempts of 300 each against balance 1000: exactly 3 must succeed, 7 must fail
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, (_, idx) =>
        db.transaction((tx) =>
          ledger.reserveSweep(tx, {
            transferId: `race-sweep-${idx}`,
            walletId,
            userId,
            blockchain: Blockchain.Ethereum,
            token: Token.ETH,
            amountMinor: 250n,
            estimatedFeeMinor: 50n,
          }),
        ),
      ),
    )

    const succeeded = results.filter((r) => r.status === "fulfilled")
    const failed = results.filter((r): r is PromiseRejectedResult => r.status === "rejected")

    expect(succeeded).toHaveLength(3)
    expect(failed).toHaveLength(7)
    for (const rejection of failed) {
      expect(rejection.reason).toBeInstanceOf(LedgerExceptions.InsufficientBalance)
    }

    expect(
      await ledger.getWalletBalanceMinor(db, { walletId, blockchain: Blockchain.Ethereum, token: Token.ETH }),
    ).toBe(100n)
    expect((await ledger.auditIntegrity()).ok).toBe(true)
  })

  it("executes 20 opposite-direction concurrent transfers without deadlocks and deduplicates parallel identical keys", async () => {
    // Prepare two accounts with 10_000 each
    const [accountA, accountB] = await db.transaction(async (tx) => {
      const ext = await ledger.ensureAccount(tx, {
        code: LedgerAccountCode.external(Blockchain.Solana, Token.SOL),
        kind: LedgerAccountKind.External,
        blockchain: Blockchain.Solana,
        token: Token.SOL,
      })
      const a = await ledger.ensureAccount(tx, {
        code: "wallet:deposit:9001:solana:SOL",
        kind: LedgerAccountKind.WalletDeposit,
        blockchain: Blockchain.Solana,
        token: Token.SOL,
      })
      const b = await ledger.ensureAccount(tx, {
        code: "wallet:deposit:9002:solana:SOL",
        kind: LedgerAccountKind.WalletDeposit,
        blockchain: Blockchain.Solana,
        token: Token.SOL,
      })
      await ledger.post(tx, {
        idempotencyKey: "seed-ab",
        type: LedgerTxType.DepositConfirm,
        entries: [
          { accountId: ext.id, blockchain: Blockchain.Solana, token: Token.SOL, amountMinor: -20_000n },
          { accountId: a.id, blockchain: Blockchain.Solana, token: Token.SOL, amountMinor: 10_000n },
          { accountId: b.id, blockchain: Blockchain.Solana, token: Token.SOL, amountMinor: 10_000n },
        ],
      })
      return [a, b]
    })

    // Fire 10 A->B and 10 B->A transfers concurrently; deterministic account lock ordering prevents deadlocks
    await Promise.all(
      Array.from({ length: 20 }, (_, i) => {
        const forward = i % 2 === 0
        const from = forward ? accountA.id : accountB.id
        const to = forward ? accountB.id : accountA.id
        return ledger.postInNewTransaction({
          idempotencyKey: `deadlock-test-${i}`,
          type: LedgerTxType.FeeAdjustment,
          entries: [
            { accountId: from, blockchain: Blockchain.Solana, token: Token.SOL, amountMinor: -100n },
            { accountId: to, blockchain: Blockchain.Solana, token: Token.SOL, amountMinor: 100n },
          ],
        })
      }),
    )

    // Also fire 5 concurrent calls with the exact same idempotencyKey
    const sameKeyResults = await Promise.all(
      Array.from({ length: 5 }, () =>
        ledger.postInNewTransaction({
          idempotencyKey: "concurrent-same-key",
          type: LedgerTxType.FeeAdjustment,
          entries: [
            { accountId: accountA.id, blockchain: Blockchain.Solana, token: Token.SOL, amountMinor: -500n },
            { accountId: accountB.id, blockchain: Blockchain.Solana, token: Token.SOL, amountMinor: 500n },
          ],
        }),
      ),
    )
    const txIds = new Set(sameKeyResults.map((r) => r.transaction.id))
    expect(txIds.size).toBe(1)

    const [afterA] = await db.select().from(ledgerAccounts).where(eq(ledgerAccounts.id, accountA.id))
    const [afterB] = await db.select().from(ledgerAccounts).where(eq(ledgerAccounts.id, accountB.id))

    expect(BigInt(afterA.balanceMinor)).toBe(9_500n)
    expect(BigInt(afterB.balanceMinor)).toBe(10_500n)
    expect((await ledger.auditIntegrity()).ok).toBe(true)
  })

  it("reserves, settles (with fee refund), and releases energy funding via clearing:energy symmetrically", async () => {
    const [targetCharge] = await db
      .insert(charges)
      .values({ type: ChargeType.Charge, userId, special: false })
      .returning()
    const [targetWallet] = await db
      .insert(chargeWallets)
      .values({
        chargeId: targetCharge.id,
        blockchain: Blockchain.Ethereum,
        address: "0x0000000000000000000000000000000000002002",
        derivationIndex: 1,
      })
      .returning()

    await db.transaction((tx) =>
      ledger.recordDepositConfirmation(tx, {
        depositId: "dep-main-gas",
        walletId,
        userId,
        blockchain: Blockchain.Ethereum,
        token: Token.ETH,
        amountMinor: 100_000n,
        txid: "0xgas",
      }),
    )

    // 1. Reserve 30_000 top-up + 5_000 estimated gas fee -> mainWallet drops to 65_000, clearing:energy holds 35_000
    await db.transaction((tx) =>
      ledger.reserveEnergyFunding(tx, {
        transferId: "ef-1",
        mainWalletId: walletId,
        userId,
        blockchain: Blockchain.Ethereum,
        amountMinor: 30_000n,
        estimatedFeeMinor: 5_000n,
      }),
    )
    expect(
      await ledger.getWalletBalanceMinor(db, { walletId, blockchain: Blockchain.Ethereum, token: Token.ETH }),
    ).toBe(65_000n)

    // 2. Settle with actual fee 3_000 -> targetWallet gets 30_000, mainWallet gets 2_000 refund (= 67_000), clearing = 0
    await db.transaction((tx) =>
      ledger.settleEnergyFunding(tx, {
        transferId: "ef-1",
        mainWalletId: walletId,
        targetWalletId: targetWallet.id,
        userId,
        blockchain: Blockchain.Ethereum,
        amountMinor: 30_000n,
        estimatedFeeMinor: 5_000n,
        actualFeeMinor: 3_000n,
        txid: "0xef1",
      }),
    )
    expect(
      await ledger.getWalletBalanceMinor(db, { walletId, blockchain: Blockchain.Ethereum, token: Token.ETH }),
    ).toBe(67_000n)
    expect(
      await ledger.getWalletBalanceMinor(db, {
        walletId: targetWallet.id,
        blockchain: Blockchain.Ethereum,
        token: Token.ETH,
      }),
    ).toBe(30_000n)

    const [energyClearing] = await db
      .select()
      .from(ledgerAccounts)
      .where(eq(ledgerAccounts.code, LedgerAccountCode.clearingEnergy(Blockchain.Ethereum, Token.ETH)))
    expect(BigInt(energyClearing.balanceMinor)).toBe(0n)

    // 3. Reserve a 2nd transfer and release on failure -> mainWallet restored to 67_000
    await db.transaction((tx) =>
      ledger.reserveEnergyFunding(tx, {
        transferId: "ef-2",
        mainWalletId: walletId,
        userId,
        blockchain: Blockchain.Ethereum,
        amountMinor: 10_000n,
        estimatedFeeMinor: 2_000n,
      }),
    )
    expect(
      await ledger.getWalletBalanceMinor(db, { walletId, blockchain: Blockchain.Ethereum, token: Token.ETH }),
    ).toBe(55_000n)
    await db.transaction((tx) => ledger.releaseEnergyFunding(tx, { transferId: "ef-2" }))
    expect(
      await ledger.getWalletBalanceMinor(db, { walletId, blockchain: Blockchain.Ethereum, token: Token.ETH }),
    ).toBe(67_000n)

    expect((await ledger.auditIntegrity()).ok).toBe(true)
  })
})
