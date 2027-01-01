import type { Blockchain } from "../blockchain.enum"
import { ChargeInvoiceStatus, DepositStatus } from "../entities"
import { NeverError } from "../errors"
import type { FiatCurrency } from "../fiat-currency.enum"
import { Numeric } from "../numeric"
import type {
  ChargeResponse,
  InvoiceResponse,
  InvoiceTransactionResponse,
  InvoiceTransactionStatus,
} from "../schemas/payment.schema"
import type { Token } from "../token.enum"
import { TokenService } from "../token.service"

export function mapDepositStatusToInvoiceTxStatus(status: DepositStatus): InvoiceTransactionStatus {
  switch (status) {
    case DepositStatus.Pending:
      return "pending"
    case DepositStatus.Confirmed:
      return "confirmed"
    case DepositStatus.Orphaned:
      return "failed"
    default:
      throw new NeverError(status)
  }
}

/**
 * Classifies an invoice's payment status given confirmed minor-unit total, expected crypto price,
 * and allowed percentage deviation (`tolerancePercent`) using exact decimal arithmetic.
 */
export function calculateInvoiceStatus(params: {
  expectedCryptoAmount: string | Numeric
  confirmedCryptoAmount: string | Numeric
  tolerancePercent: string | number | Numeric
}): ChargeInvoiceStatus {
  const price = new Numeric(params.expectedCryptoAmount)
  const paid = new Numeric(params.confirmedCryptoAmount)
  const tolerance = new Numeric(params.tolerancePercent)

  if (paid.lte(0)) {
    return ChargeInvoiceStatus.Pending
  }

  // Percentage difference: ((paid - price) / price) * 100
  const diffPercent = paid.minus(price).div(price).mul(100)

  if (diffPercent.lt(tolerance.neg())) {
    return ChargeInvoiceStatus.UnderPaid
  }
  if (diffPercent.gt(tolerance)) {
    return ChargeInvoiceStatus.OverPaid
  }
  return ChargeInvoiceStatus.Paid
}

export interface SerializeInvoiceInput {
  charge: {
    id: string
    reference: string | null
    memo: bigint | null
    projectId: string | null
    createdAt: Date
  }
  invoice: {
    token: Token
    blockchain: Blockchain
    fiatCurrency: FiatCurrency
    fiatPrice: string
    cryptoPrice: string
    vsCryptoRate: string
    tolerancePercent: string
    status: ChargeInvoiceStatus
    expiresAt: Date
  }
  wallet: {
    id: bigint
    address: string | null
  }
  deposits: ReadonlyArray<{
    id: string
    txid: string
    token: Token
    blockchain: Blockchain
    amountMinor: string
    status: DepositStatus
    createdAt: Date
  }>
}

export function serializeInvoice(input: SerializeInvoiceInput): InvoiceResponse {
  const { charge, invoice, wallet } = input
  const { token, blockchain } = invoice
  const decimals = TokenService.getDecimals(token, blockchain)

  const vsCryptoRate = new Numeric(invoice.vsCryptoRate)
  const vsFiatRate = new Numeric(1).div(vsCryptoRate)

  const relevantDeposits = input.deposits
    .filter((dep) => dep.token === token && dep.blockchain === blockchain)
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())

  let pendingMinor = 0n
  let confirmedMinor = 0n

  const txs: InvoiceTransactionResponse[] = relevantDeposits.map((dep) => {
    const rawMinor = BigInt(dep.amountMinor)
    const status = mapDepositStatusToInvoiceTxStatus(dep.status)
    if (status === "pending") {
      pendingMinor += rawMinor
    } else if (status === "confirmed") {
      confirmedMinor += rawMinor
    }
    return {
      id: dep.id,
      txid: dep.txid,
      amount: TokenService.fromMinorUnits(rawMinor, { token, blockchain }).toFixed(decimals),
      status,
      detectedAt: dep.createdAt.toISOString(),
    }
  })

  const expectedMinor = TokenService.toMinorUnits(invoice.cryptoPrice, { token, blockchain })
  const remainingMinor = expectedMinor - (pendingMinor + confirmedMinor)

  return {
    id: charge.id,
    token,
    blockchain,
    address: wallet.address ?? "",
    status: invoice.status,
    rates: {
      vsFiat: vsFiatRate.toFixed(18),
      vsCrypto: vsCryptoRate.toFixed(18),
    },
    pricing: {
      fiat: {
        amount: invoice.fiatPrice,
        currency: invoice.fiatCurrency,
      },
      crypto: {
        amount: invoice.cryptoPrice,
        currency: token,
      },
    },
    totals: {
      confirmed: TokenService.fromMinorUnits(confirmedMinor, { token, blockchain }).toFixed(decimals),
      pending: TokenService.fromMinorUnits(pendingMinor, { token, blockchain }).toFixed(decimals),
      remaining: TokenService.fromMinorUnits(remainingMinor, { token, blockchain }).toFixed(decimals),
    },
    meta: {
      memo: charge.memo !== null ? charge.memo.toString() : null,
      reference: charge.reference,
      tolerancePercent: Number(invoice.tolerancePercent),
    },
    walletId: wallet.id.toString(),
    txs,
    projectId: charge.projectId ?? "",
    expiresAt: invoice.expiresAt.toISOString(),
    createdAt: charge.createdAt.toISOString(),
  }
}

export function serializeCharge(input: {
  charge: {
    id: string
    reference: string | null
    memo: bigint | null
    projectId: string | null
    createdAt: Date
  }
  wallets: ReadonlyArray<{
    blockchain: Blockchain
    address: string | null
  }>
}): ChargeResponse {
  const addresses: Partial<Record<Blockchain, string>> = {}
  for (const wallet of input.wallets) {
    if (wallet.address) {
      addresses[wallet.blockchain] = wallet.address
    }
  }
  return {
    id: input.charge.id,
    reference: input.charge.reference,
    memo: input.charge.memo !== null ? input.charge.memo.toString() : null,
    addresses,
    projectId: input.charge.projectId,
    createdAt: input.charge.createdAt.toISOString(),
  }
}
