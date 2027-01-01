import { Blockchain as PayBlockchain, Token } from "@share"
import { Address, beginCell, Cell, type Contract, loadMessage, toNano, type Transaction, TupleBuilder } from "@ton/core"
import { Blockchain as TonSandboxBlockchain } from "@ton/sandbox"
import { describe, expect, it, vi } from "vitest"
import { TonAdapter } from "./ton.adapter"

const TEST_SEED_HEX = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f"

/**
 * Bridges a real in-memory `@ton/sandbox` TVM blockchain directly into `TonAdapter`'s `TonClient`
 * so signed BOCs, `WalletContractV4` StateInit deployment, seqno tracking, and real TVM execution
 * run in milliseconds with zero Docker overhead.
 */
function attachSandboxToTonAdapter(adapter: TonAdapter, sandbox: TonSandboxBlockchain) {
  const txHistory = new Map<string, Transaction[]>()
  let seqnoCounter = 100

  const recordTransactions = (txs: Transaction[]) => {
    for (const tx of txs) {
      const accountAddr = new Address(0, Buffer.from(tx.address.toString(16).padStart(64, "0"), "hex")).toRawString()
      const list = txHistory.get(accountAddr) ?? []
      list.unshift(tx) // newest first, matching TonClient.getTransactions order
      txHistory.set(accountAddr, list)
    }
    seqnoCounter += 1
  }

  const sandboxClient = {
    getMasterchainInfo: () => Promise.resolve({ latestSeqno: seqnoCounter }),
    isContractDeployed: async (address: Address) => {
      const smc = await sandbox.getContract(address)
      return smc.accountState?.type === "active"
    },
    getBalance: async (address: Address) => {
      const smc = await sandbox.getContract(address)
      return smc.balance
    },
    getTransactions: (address: Address, opts?: { limit?: number }) => {
      const list = txHistory.get(address.toRawString()) ?? []
      return Promise.resolve(list.slice(0, opts?.limit ?? 25))
    },
    sendFile: async (boc: Buffer) => {
      const cell = Cell.fromBoc(boc)[0]
      const msg = loadMessage(cell.beginParse())
      const result = await sandbox.sendMessage(msg)
      recordTransactions(result.transactions)
    },
    open: <T extends Contract>(contract: T) => sandbox.openContract(contract),
    runMethod: async (address: Address, name: string, stack?: unknown[]) => {
      const smc = await sandbox.getContract(address)
      const res = await smc.get(name, (stack as never) ?? [])
      return { stack: res.stackReader }
    },
  }

  ;(adapter as unknown as { client: typeof sandboxClient }).client = sandboxClient
  return { recordTransactions, sandboxClient }
}

describe("TON Adapter on real TVM (@ton/sandbox) & Jetton Security / Accounting", () => {
  it("executes real undeployed WalletContractV4 funding -> scanRange(memo) -> StateInit deploy transfer -> 2nd seqno transfer on real TVM", async () => {
    const sandbox = await TonSandboxBlockchain.create()
    const treasury = await sandbox.treasury("customer")

    const ton = new TonAdapter({ rpcUrl: "http://127.0.0.1:8081/jsonRPC", requiredConfirmations: 1 })
    const { recordTransactions } = attachSandboxToTonAdapter(ton, sandbox)

    const depositWallet = await ton.deriveAddress({ seedHex: TEST_SEED_HEX, derivationIndex: 0, memo: "424242" })
    const coldVault = await ton.deriveAddress({ seedHex: TEST_SEED_HEX, derivationIndex: 1 })

    // 1. Customer sends 2 TON with text comment memo "424242" to our undeployed deposit wallet
    const depositResult = await treasury.send({
      to: Address.parse(depositWallet.address),
      value: toNano("2"),
      bounce: false,
      body: beginCell().storeUint(0, 32).storeStringTail("424242").endCell(),
    })
    recordTransactions(depositResult.transactions)

    // 2. scanRange observes the real TVM deposit & extracts the memo
    const observed = await ton.scanRange(1, 100, { addresses: new Set([depositWallet.address]) })
    expect(observed).toHaveLength(1)
    expect(observed[0]).toMatchObject({
      blockchain: PayBlockchain.TON,
      token: Token.GRAM,
      to: depositWallet.address,
      memo: "424242",
      amountMinor: toNano("2"),
    })
    expect(await ton.getBalance(depositWallet.address, Token.GRAM)).toBe(toNano("2"))

    // 3. Build & sign 1st transfer from the UNDEPLOYED wallet (seqno=0, automatically includes StateInit)
    const built1 = await ton.buildAndSignTransfer({
      from: depositWallet.address,
      to: coldVault.address,
      token: Token.GRAM,
      amountMinor: toNano("1"),
      memo: "sweep-1",
      seedHex: TEST_SEED_HEX,
      derivationIndex: 0,
    })
    expect(built1.meta).toMatchObject({ address: depositWallet.address, seqno: 0, isJetton: false })

    // 4. Broadcast signed BOC directly onto the real TVM!
    const bc1 = await ton.broadcast(built1.rawTx)
    expect(bc1.txid).toBe(built1.txid)
    expect(await ton.getBalance(coldVault.address, Token.GRAM)).toBe(toNano("1"))

    // 5. checkTransaction confirms using external inMessage hash and reports real TVM fees
    const status1 = await ton.checkTransaction(bc1.txid, built1.meta)
    expect(status1.state).toBe("confirmed")
    if (status1.state === "confirmed") {
      expect(status1.actualFeeMinor).toBeGreaterThan(0n)
    }

    // 6. Build & broadcast 2nd transfer from the now-deployed wallet (seqno must increment to 1)
    const built2 = await ton.buildAndSignTransfer({
      from: depositWallet.address,
      to: coldVault.address,
      token: Token.GRAM,
      amountMinor: toNano("0.5"),
      seedHex: TEST_SEED_HEX,
      derivationIndex: 0,
    })
    expect(built2.meta).toMatchObject({ address: depositWallet.address, seqno: 1, isJetton: false })

    const bc2 = await ton.broadcast(built2.rawTx)
    expect(await ton.getBalance(coldVault.address, Token.GRAM)).toBe(toNano("1.5"))
    const status2 = await ton.checkTransaction(bc2.txid, built2.meta)
    expect(status2.state).toBe("confirmed")
  })

  it("blocks spoofed Jetton notifications, caches Jetton wallet lookups (0 extra RPCs), extracts Jetton memo, ignores excesses, and detects Jetton bounces", async () => {
    const ton = new TonAdapter({ rpcUrl: "http://127.0.0.1:8081/jsonRPC", requiredConfirmations: 1 })
    const wallet = await ton.deriveAddress({ seedHex: TEST_SEED_HEX, derivationIndex: 5 })
    const sender = await ton.deriveAddress({ seedHex: TEST_SEED_HEX, derivationIndex: 6 })
    const realJettonWallet = Address.parse(
      (await ton.deriveAddress({ seedHex: TEST_SEED_HEX, derivationIndex: 99 })).address,
    )
    const fakeJettonWallet = Address.parse(
      (await ton.deriveAddress({ seedHex: TEST_SEED_HEX, derivationIndex: 98 })).address,
    )

    const buildNotificationBody = (amount: bigint, memoText?: string) => {
      const b = beginCell()
        .storeUint(0x7362d09c, 32) // transfer_notification
        .storeUint(1n, 64) // query_id
        .storeCoins(amount)
        .storeAddress(Address.parse(sender.address))
      if (memoText) {
        b.storeBit(1).storeRef(beginCell().storeUint(0, 32).storeStringTail(memoText).endCell())
      } else {
        b.storeBit(0)
      }
      return b.endCell()
    }

    const fakeTx = {
      lt: 10n,
      hash: () => Buffer.alloc(32, 0x01),
      totalFees: { coins: 1_000_000n },
      description: { type: "generic", computePhase: { type: "vm", success: true, exitCode: 0 } },
      inMessage: {
        info: { type: "internal", bounced: false, src: fakeJettonWallet, value: { coins: 1n } },
        body: buildNotificationBody(999_000_000n, "spoofed"),
      },
    }

    const realTx = {
      lt: 11n,
      hash: () => Buffer.alloc(32, 0x02),
      totalFees: { coins: 1_000_000n },
      description: { type: "generic", computePhase: { type: "vm", success: true, exitCode: 0 } },
      inMessage: {
        info: { type: "internal", bounced: false, src: realJettonWallet, value: { coins: 1n } },
        body: buildNotificationBody(50_000_000n, "777888"),
      },
    }

    const excessesTx = {
      lt: 12n,
      hash: () => Buffer.alloc(32, 0x03),
      totalFees: { coins: 1_000_000n },
      description: { type: "generic", computePhase: { type: "vm", success: true, exitCode: 0 } },
      inMessage: {
        info: { type: "internal", bounced: false, src: realJettonWallet, value: { coins: 45_000_000n } },
        body: beginCell().storeUint(0xd53276db, 32).storeUint(7n, 64).endCell(),
      },
    }

    const runMethodMock = vi.fn().mockImplementation(() => {
      const tb = new TupleBuilder()
      tb.writeAddress(realJettonWallet)
      return Promise.resolve({
        stack: {
          readAddress: () => realJettonWallet,
        },
      })
    })

    const client = (ton as unknown as { client: Record<string, unknown> }).client
    client.runMethod = runMethodMock
    client.getTransactions = vi.fn().mockResolvedValue([excessesTx, realTx, fakeTx])
    client.getMasterchainInfo = vi.fn().mockResolvedValue({ latestSeqno: 500 })

    // 1. First scanRange resolves USDT Jetton Wallet ONCE, rejects spoofed fakeTx, ignores excessesTx, accepts realTx + memo
    const deposits1 = await ton.scanRange(1, 500, { addresses: new Set([wallet.address]) })
    expect(deposits1).toHaveLength(1)
    expect(deposits1[0]).toMatchObject({
      token: Token.USDT,
      amountMinor: 50_000_000n,
      memo: "777888",
    })
    expect(runMethodMock).toHaveBeenCalledTimes(1)

    // 2. Second scanRange hits the immutable cache -> 0 additional runMethod RPC calls!
    const deposits2 = await ton.scanRange(2, 501, { addresses: new Set([wallet.address]) })
    expect(deposits2).toHaveLength(1)
    expect(runMethodMock).toHaveBeenCalledTimes(1)

    // 3. checkTransaction subtracts excesses refund (45M nanotons) from attached 60M + 5M fee = 20M net fee
    const outgoingTxHash = Buffer.alloc(32, 0x09).toString("hex")
    const outgoingJettonTx = {
      lt: 11n,
      hash: () => Buffer.alloc(32, 0x09),
      totalFees: { coins: 5_000_000n },
      description: {
        type: "generic",
        computePhase: { type: "vm", success: true, exitCode: 0 },
        actionPhase: { success: true, resultCode: 0 },
      },
      inMessage: null,
    }
    client.getTransactions = vi.fn().mockResolvedValue([excessesTx, outgoingJettonTx])
    const netStatus = await ton.checkTransaction(outgoingTxHash, {
      address: wallet.address,
      isJetton: true,
      queryId: "7",
      attachedNanotons: "60000000",
    })
    expect(netStatus).toEqual({
      state: "confirmed",
      confirmations: 1,
      blockNumber: 500,
      actualFeeMinor: 20_000_000n,
    })

    // 4. Bounced Jetton transfer message marks checkTransaction as failed (0 extra RPCs)
    const bouncedJettonTx = {
      lt: 13n,
      hash: () => Buffer.alloc(32, 0x0a),
      totalFees: { coins: 1_000_000n },
      description: { type: "generic", computePhase: { type: "vm", success: true, exitCode: 0 } },
      inMessage: {
        info: { type: "internal", bounced: true, src: realJettonWallet, value: { coins: 50_000_000n } },
        body: beginCell().storeUint(0xffffffff, 32).storeUint(0x0f8a7ea5, 32).storeUint(7n, 64).endCell(),
      },
    }
    client.getTransactions = vi.fn().mockResolvedValue([bouncedJettonTx, outgoingJettonTx])
    const bouncedStatus = await ton.checkTransaction(outgoingTxHash, {
      address: wallet.address,
      isJetton: true,
      queryId: "7",
      attachedNanotons: "60000000",
    })
    expect(bouncedStatus.state).toBe("failed")
  })
})
