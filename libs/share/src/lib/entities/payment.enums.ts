export enum ChargeType {
  Charge = "charge",
  Invoice = "invoice",
}

export enum ChargeInvoiceStatus {
  Pending = "pending",
  UnderPaid = "underpaid",
  Paid = "paid",
  OverPaid = "overpaid",
  Expired = "expired",
}

export enum DepositStatus {
  Pending = "pending",
  Confirmed = "confirmed",
  Orphaned = "orphaned",
}

export enum TransferStage {
  Created = "created",
  InProcess = "in-process",
  Finished = "finished",
}

export enum TransferExecutionStatus {
  Planned = "planned",
  TransactionCreated = "transaction-created",
  Broadcasted = "broadcasted",
  Completed = "completed",
  Failed = "failed",
}
