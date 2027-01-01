import { describe, expect, it } from "vitest"
import { Blockchain } from "../blockchain.enum"
import { ChargeInvoiceStatus, DepositStatus } from "../entities"
import { FiatCurrency } from "../fiat-currency.enum"
import { Token } from "../token.enum"
import { calculateInvoiceStatus, serializeCharge, serializeInvoice } from "./payment.serializer"

describe("payment serializers and invoice tolerance math", () => {
  it("classifies underpayment, exact boundary tolerance, paid, and overpayment accurately", () => {
    expect(
      calculateInvoiceStatus({ expectedCryptoAmount: "100", confirmedCryptoAmount: "99", tolerancePercent: "1" }),
    ).toBe(ChargeInvoiceStatus.Paid)
    expect(
      calculateInvoiceStatus({ expectedCryptoAmount: "100", confirmedCryptoAmount: "98.9999", tolerancePercent: "1" }),
    ).toBe(ChargeInvoiceStatus.UnderPaid)
    expect(
      calculateInvoiceStatus({ expectedCryptoAmount: "100", confirmedCryptoAmount: "101", tolerancePercent: "1" }),
    ).toBe(ChargeInvoiceStatus.Paid)
    expect(
      calculateInvoiceStatus({ expectedCryptoAmount: "100", confirmedCryptoAmount: "101.0001", tolerancePercent: "1" }),
    ).toBe(ChargeInvoiceStatus.OverPaid)
    expect(
      calculateInvoiceStatus({ expectedCryptoAmount: "100", confirmedCryptoAmount: "0", tolerancePercent: "1" }),
    ).toBe(ChargeInvoiceStatus.Pending)
  })

  it("serializes Invoice matching v1 API contract", () => {
    const createdAt = new Date("2026-08-02T09:18:04.897Z")
    const expiresAt = new Date("2026-08-02T10:18:00.000Z")
    const result = serializeInvoice({
      charge: {
        id: "705cbb0a-50bb-4bbc-a2c2-50b038596e3e",
        reference: "order-42",
        memo: 10002n,
        projectId: "e6bcb77d-0c94-4101-b72f-bc88cde07867",
        createdAt,
      },
      invoice: {
        token: Token.USDT,
        blockchain: Blockchain.Ethereum,
        fiatCurrency: FiatCurrency.USD,
        fiatPrice: "500.00",
        cryptoPrice: "500.538580000000000000",
        vsCryptoRate: "1.001077159023109000",
        tolerancePercent: "1.00",
        status: ChargeInvoiceStatus.Pending,
        expiresAt,
      },
      wallet: {
        id: 7n,
        address: "0x962e3a8247d53ed08896354519eb2a46a427f1bd",
      },
      deposits: [
        {
          id: "dep-1",
          txid: "0xtx1",
          token: Token.USDT,
          blockchain: Blockchain.Ethereum,
          amountMinor: "200000000",
          status: DepositStatus.Confirmed,
          createdAt: new Date("2026-08-02T09:20:00.000Z"),
        },
        {
          id: "dep-2",
          txid: "0xtx2",
          token: Token.USDT,
          blockchain: Blockchain.Ethereum,
          amountMinor: "100000000",
          status: DepositStatus.Pending,
          createdAt: new Date("2026-08-02T09:25:00.000Z"),
        },
      ],
    })

    expect(result.totals).toEqual({
      confirmed: "200.000000",
      pending: "100.000000",
      remaining: "200.538580",
    })
    expect(result.meta).toEqual({
      memo: "10002",
      reference: "order-42",
      tolerancePercent: 1,
    })
    expect(result.txs.map((t) => t.id)).toEqual(["dep-2", "dep-1"])
    expect(result.walletId).toBe("7")
  })

  it("serializes Charge matching v1 API contract", () => {
    const createdAt = new Date("2026-08-02T19:35:33.035Z")
    const result = serializeCharge({
      charge: {
        id: "cedb1171-66b1-4eae-8781-4ff3362f3e5c",
        reference: null,
        memo: 10003n,
        projectId: "019fc3f9-73a0-71e8-990a-866bbb00db80",
        createdAt,
      },
      wallets: [
        { blockchain: Blockchain.Bitcoin, address: "bc1qtest" },
        { blockchain: Blockchain.Ethereum, address: "0x4b3b7d448a36e1fd21104c116f98043f4f9112d9" },
      ],
    })

    expect(result).toEqual({
      id: "cedb1171-66b1-4eae-8781-4ff3362f3e5c",
      reference: null,
      memo: "10003",
      addresses: {
        bitcoin: "bc1qtest",
        ethereum: "0x4b3b7d448a36e1fd21104c116f98043f4f9112d9",
      },
      projectId: "019fc3f9-73a0-71e8-990a-866bbb00db80",
      createdAt: "2026-08-02T19:35:33.035Z",
    })
  })
})
