export enum LedgerAccountKind {
  External = "external",
  WalletDeposit = "wallet_deposit",
  WalletGas = "wallet_gas",
  ClearingEnergy = "clearing_energy",
  ClearingSweep = "clearing_sweep",
  ExpenseNetworkFee = "expense_network_fee",
}

export enum LedgerTxType {
  DepositConfirm = "deposit_confirm",
  DepositReorg = "deposit_reorg",
  EnergyReserve = "energy_reserve",
  EnergySettle = "energy_settle",
  EnergyRelease = "energy_release",
  EnergyFund = "energy_fund",
  SweepReserve = "sweep_reserve",
  SweepSettle = "sweep_settle",
  SweepRelease = "sweep_release",
  FeeAdjustment = "fee_adjustment",
}
