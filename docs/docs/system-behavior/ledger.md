---
title: Double-Entry Ledger
sidebar_position: 2
---

# Double-Entry Ledger

0xPay tracks all internal value movements using an append-only, double-entry ledger stored in PostgreSQL. Instead of
mutating wallet balances in place, every financial event is recorded as a balanced set of immutable ledger entries.

## Core Principles

- **Append-Only Accounting** — ledger entries are never updated or deleted. Corrections and blockchain
  reorganizations are recorded as compensating transactions.
- **Minor-Unit Integer Precision** — all amounts are stored as exact integers (`numeric(78, 0)` in PostgreSQL /
  `bigint` in TypeScript). Floating-point arithmetic is never used for balances, amounts, or fees.
- **Zero-Sum Invariant** — for every `(tx_id, blockchain, token)` tuple, the sum of all ledger entry amounts equals
  zero. This invariant is enforced inside PostgreSQL transactions.
- **Deterministic Locking** — concurrent balance mutations acquire row locks using deterministic
  `ORDER BY id ASC FOR UPDATE` ordering to prevent deadlocks under simultaneous deposits and sweeps.
- **Idempotency** — every ledger transaction requires a unique `idempotency_key`, ensuring retries and duplicate queue
  deliveries cannot double-post.

---

## Account Kinds

| Account Kind          | Description                                                                   |
| --------------------- | ----------------------------------------------------------------------------- |
| `external`            | Counterparty boundary outside 0xPay (incoming deposits and cold-wallet exits) |
| `wallet_deposit`      | Funds held in a generated invoice or charge deposit wallet                    |
| `wallet_gas`          | Native gas/energy balance held in a wallet for token sweep execution          |
| `clearing_energy`     | In-flight native gas/energy funding between reservation and settlement        |
| `clearing_sweep`      | In-flight funds reserved for an outgoing sweep or consolidation               |
| `expense_network_fee` | On-chain network fees consumed by energy funding, sweeps, and consolidation   |

---

## Transaction Types

| Transaction Type  | Description                                                              |
| ----------------- | ------------------------------------------------------------------------ |
| `deposit_confirm` | Credits a `wallet_deposit` account when an incoming deposit is confirmed |
| `deposit_reorg`   | Reverses a previously confirmed deposit after a blockchain reorg         |
| `energy_reserve`  | Reserves native assets prior to funding a deposit wallet's gas/energy    |
| `energy_settle`   | Settles a completed gas/energy funding transaction                       |
| `energy_release`  | Releases reserved gas/energy funds when a funding attempt is aborted     |
| `energy_fund`     | Credits `wallet_gas` for a token sweep using Delta Energy Funding        |
| `sweep_reserve`   | Moves funds from `wallet_deposit` into `clearing_sweep` before broadcast |
| `sweep_settle`    | Settles a confirmed sweep to `external` and records `expense_network_fee`|
| `sweep_release`   | Releases reserved funds back to `wallet_deposit` if a sweep fails        |
| `fee_adjustment`  | Reconciles differences between estimated and realized on-chain fees      |

---

## Reorganization Reversals & Integrity Auditing

When a previously confirmed transaction is invalidated by a blockchain reorganization, the ledger posts a
`deposit_reorg` transaction referencing the original transaction via `reverses_tx_id`. Because reversals are
append-only and idempotent, the full audit trail remains intact.

The gateway continuously runs live integrity checks verifying the zero-sum invariant across all accounts and surfaces
the current ledger health status in the Admin Console overview and `/admin` Ledger Explorer.
