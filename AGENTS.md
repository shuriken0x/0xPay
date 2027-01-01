# 0xPay

AI attribution is forbidden. Do not add `Co-Authored-By` trailers, "Generated with" lines, or any other mention of AI tools to commits, pull requests, issues, code, or documentation.

## Repository boundaries

- `apps/api` — NestJS 12 backend API, Drizzle ORM, PostgreSQL (`pg-boss`), Redis, Socket.IO.
- `apps/web` — Next.js 16 + React 19 Admin Console and Hosted Invoice Checkout.
- `apps/e2e` — Playwright browser E2E test suite and harness.
- `libs/share` — Isomorphic shared Drizzle schema, domain models, Zod 4 schemas, `Numeric`, errors, and enums.
- `libs/mq` — PostgreSQL-backed `pg-boss` queue module.
- `libs/chains` — Pure blockchain `ChainAdapter` implementations (no NestJS or DB dependencies).
- `tools/devops` — Deployment, backup, healthcheck, and VM test tooling.

## Core engineering rules

- **Money & precision:** Never use floating-point math for amounts, balances, fees, or rates. Use `Numeric` from `@share/numeric` or `bigint` minor units (`numeric(78, 0)` in PostgreSQL).
- **Double-entry ledger:** All balance mutations go through `LedgerService` inside a Drizzle transaction with deterministic `ORDER BY id ASC FOR UPDATE` locking and unique `idempotency_key`. Never mutate or delete `ledger_entries`.
- **Transactions & `pg-boss`:** Inside `db.transaction(async (tx) => ...)`, use only `tx` and pass `db: fromDrizzle(tx, sql)` to `mq.send(...)`.
- **Secrets:** Never read, log, or commit `settings.yaml`, `dev-settings.yaml`, `.env*`, seeds, mnemonics, private keys, webhook secrets, or RPC credentials.
- **Verification:** Run `pnpm verify` (`typecheck`, `lint:gate`, `test`, `build`) and `pnpm knip` before completing work.
- **Language:** All code, comments, JSDoc, and UI text in English. Chat explanations to the user in Russian.
