export enum WebhookStatus {
  Pending = "pending",
  Processing = "processing",
  Retrying = "retrying",
  Delivered = "delivered",
  Abandoned = "abandoned",
}

export enum WebhookType {
  Charge = "charge",
  Invoice = "invoice",
}

export enum ChargeEvent {
  PendingPayment = "charge:payment:pending",
  ConfirmedPayment = "charge:payment:confirmed",
  FailedPayment = "charge:payment:failed",
}

export enum InvoiceEvent {
  PendingPayment = "invoice:payment:pending",
  ConfirmedPayment = "invoice:payment:confirmed",
  FailedPayment = "invoice:payment:failed",
  LatePayment = "invoice:payment:late",

  UnderPaid = "invoice:underpaid",
  Paid = "invoice:paid",
  OverPaid = "invoice:overpaid",
  Expired = "invoice:expired",
}
