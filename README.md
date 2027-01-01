# 0xPay

![0xPay — Crypto Payment Gateway](./docs/static/images/preview.png)

Self-hosted, non-custodial multi-chain cryptocurrency payment gateway engineered for strict financial correctness.

Built with **TypeScript 7**, **NestJS 12**, **Drizzle ORM**, **PostgreSQL 19 (`pg-boss`)**, **Next.js 16**, and an **append-only Double-Entry Ledger** across **7 blockchain families (15 networks)**.

**Documentation:** [https://shuriken0x.github.io/0xPay/](https://shuriken0x.github.io/0xPay/)

---

## Architecture

```mermaid
flowchart LR
  Merchant["Merchant Backend<br/>(Basic Auth + Idempotency-Key)"] -->|REST v1 API| Proxy["Traefik / Reverse Proxy"]
  Customer["Customer Browser"] -->|Hosted Checkout /invoice/:id| Proxy
  Admin["Operator Browser"] -->|Admin Console /admin| Proxy

  Proxy -->|/api, /health| API["apps/api<br/>NestJS 12 + Rspack"]
  Proxy -->|/| Web["apps/web<br/>Next.js 16 + TanStack Query"]

  API -->|Transactional Writes + pg-boss Jobs| PG[("PostgreSQL 19<br/>Double-Entry Ledger + Queues")]
  API -->|Sessions & Rate Limiting| Redis[("Redis 8")]
  API -->|Pluggable ChainAdapter| Chains["libs/chains<br/>7 Families / 15 Networks"]
  API -->|HMAC-SHA256 Webhooks| MerchantHook["Merchant Webhook Endpoint"]
  Chains -->|JSON-RPC / REST| Nodes["Blockchain Nodes<br/>EVM / UTXO / Solana / TRON / TON / XRP / XMR"]
```

---

## Core Engineering Highlights

- **Append-Only Double-Entry Ledger (`apps/api/src/modules/ledger`)**
  - All monetary and on-chain amounts are stored in integer minor units (`numeric(78, 0)` / `bigint`) — zero floating-point arithmetic anywhere in the stack.
  - Strict zero-sum invariant per `(tx_id, blockchain, token)` enforced inside PostgreSQL transactions.
  - Deterministic account lock ordering (`ORDER BY id ASC FOR UPDATE`) preventing deadlocks under concurrent payouts and sweeps.
  - Idempotent reorg reversals (`reverses_tx_id`) and live mathematical integrity verification (`LedgerService.auditIntegrity()`).
- **Single-Broker Transactional Queues (`libs/mq`)**
  - Powered by `pg-boss` using `db: fromDrizzle(tx, sql)`: business state transitions, ledger postings, and background jobs commit atomically in the same PostgreSQL transaction — eliminating RabbitMQ and separate outbox relays.
- **Pluggable Multi-Chain Engine (`libs/chains`)**
  - All 7 blockchain families sit behind one pure `ChainAdapter` contract with zero NestJS or database coupling.
  - HD keys are derived deterministically in memory on demand; private keys and seeds are never persisted in PostgreSQL.
  - Supports ERC-20 / TRC-20 / SPL token sweeping with automated per-wallet **Delta Energy Funding** (`EnergyFundingService`) and dual-threshold **Forwarding** (`ForwardingService`).
- **100% Backwards-Compatible v1 Merchant API**
  - Drop-in compatibility for `Invoice API`, `Charge API`, `Payout API`, and `Webhook API` (`Basic Auth` with `PROJECT_ID:PROJECT_SECRET`, `X-Webhook-Signature` HMAC-SHA256 over raw body, exponential retry backoff `10s -> 10m` for up to 3 days), plus optional `Idempotency-Key` support and opt-in `invoice:payment:late` notifications.
  - Full OpenAPI 3.1 specification in [`docs/openapi.yaml`](./docs/openapi.yaml).
- **Admin Console & Hosted Checkout (`apps/web`)**
  - Live Hosted Invoice Checkout (`/invoice/[id]`) with automatic status polling, countdown timer, `ROUND_UP` display formatting (preventing customer underpayments from truncation), memo/DestinationTag alerts, and explorer links.
  - Operator Admin Console (`/admin`) with live Double-Entry Ledger integrity indicator, project management (one-time API secret reveal), invoices, charges, ledger explorer, payouts, and webhook delivery logs.

---

## Supported Networks & Assets (7 Families / 15 Blockchains)

| Family | Networks | Assets | Special Capabilities |
| :--- | :--- | :--- | :--- |
| **EVM** | `ethereum`, `polygon`, `bsc`, `arbitrum`, `base`, `avalanche`, `optimism` | `ETH`, `POL`, `BNB`, `AVAX`, `ARB`, `OP`, `USDT`, `USDC`, `DAI`, `USDS`, `LINK` | EIP-1559 signing, ERC-20 `Transfer` log indexing, ETH/native delta energy funding, unused gas refunds |
| **UTXO** | `bitcoin`, `litecoin`, `dogecoin` | `BTC`, `LTC`, `DOGE` | BIP-84 P2WPKH / BIP-44 P2PKH derivation, coinbase exclusion, PSBT SegWit signing, UTXO sweeping |
| **Solana** | `solana` | `SOL`, `USDT`, `USDC` | Native SOL & SPL token indexing (including v0 ALT `loadedAddresses`), exact lamport fee accounting |
| **TRON** | `tron` | `TRX`, `USDT` | TRC-20 log indexing, TRX energy funding for token sweeps, payout & forwarding support |
| **TON** | `ton` | `GRAM`, `USDT` | Mandatory numeric `memo` routing & verification, bounce-safe transfer handling |
| **Ripple** | `ripple` | `XRP` | `DestinationTag` routing, Partial Payment (`delivered_amount`) protection |
| **Monero** | `monero` | `XMR` | Modular subaddress derivation & JSON-RPC wallet client (`libs/chains/src/lib/adapters/monero`) |

---

## Monorepo Layout

```text
0xPay/
├── apps/
│   ├── api/        # NestJS 12 backend, Drizzle ORM migrations, pg-boss workers, Rspack build
│   ├── web/        # Next.js 16 + React 19 Admin Console & Hosted Invoice Checkout
│   └── e2e/        # Playwright browser E2E suite (Desktop Chrome, Pixel 7, iPhone 15 + axe-core)
├── libs/
│   ├── share/      # Isomorphic Drizzle schema, Zod 4 contracts, Numeric decimal math, serializers
│   ├── mq/         # Typed pg-boss queue primitives (defineQueue, @MQWork, MQExplorer)
│   └── chains/     # Pure ChainAdapter implementations for all 7 blockchain families
├── tools/
│   └── devops/     # Server provisioning, Docker Compose rendering, deploys, restic backups, VM tests
├── deployment/     # Production Docker Compose & Nginx/Traefik configs
└── docs/           # Docusaurus documentation site (source in docs/docs/)
    └── openapi.yaml
```

---

## Quick Start

### Prerequisites

- **Node.js** `>= 26.5.0`
- **pnpm** `12.26.0`
- **Docker** & **Docker Compose** (for local PostgreSQL 19, Redis 8, Traefik, and Nginx)
- Optional for live local blockchain E2E tests: **Foundry (`anvil`)**, **Surfpool (`surfpool`)**, and Docker image `kylemanna/bitcoind:dev`

### Local Setup

```bash
cp dev-settings.example.yaml dev-settings.yaml
pnpm install
pnpm dev:stack:infra
pnpm api:drizzle:migrate
pnpm build
```

Run development servers (API + Web):

```bash
pnpm dev
```

---

## Verification & Testing Suite

Every change is verified across static analysis, unit tests, PostgreSQL concurrency tests, live local blockchain nodes, and real browser E2E tests:

```bash
# 1. Full static gate + unit tests + schema check + production builds (Rspack + Next.js)
pnpm verify

# 2. PostgreSQL integration tests (10-way concurrent double-spend race & 20-way deadlock test)
pnpm test:int

# 3. API & Live Blockchain Node E2E tests:
#    - Live Anvil: ETH deposits + confirmation thresholds + evm_revert reorg reversal
#    - Live Anvil: ETH signed EIP-1559 payout + unused gas refund + exact wei reconciliation
#    - Live Anvil: ERC-20 USDT deposit -> ETH Energy Funding -> auto-sweep -> multi-asset reconciliation
#    - Live Surfpool: Solana signed SOL deposit + signed SOL payout + exact lamport reconciliation
#    - Live Bitcoin Core regtest: BTC SegWit deposit + confirmations + signed P2WPKH PSBT sweep
#    - 7-family multi-currency full flow (TRON TRC-20, Polygon USDC, Solana USDC, LTC, TON, XRP, XMR)
#    - v1 Merchant API contract + HMAC-SHA256 webhook retries + Admin API
pnpm test:e2e

# 4. Real Browser Playwright E2E (Desktop Chrome, Pixel 7, iPhone 15 + WCAG 2 AA axe-core + overflow)
pnpm test:e2e:web
```

---

## Merchant API Example

Create an invoice with optional idempotency key:

```bash
curl -X POST "http://localhost:3200/api/invoice/create" \
  -u "$PROJECT_ID:$PROJECT_SECRET" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: order-1042" \
  -d '{
    "token": "USDT",
    "blockchain": "ethereum",
    "price": { "amount": "100", "currency": "USD" },
    "reference": "order-1042"
  }'
```

Open the hosted checkout page directly at `http://localhost:3200/invoice/<invoice_id>` or retrieve live status via `GET /api/invoice/retrieve?id=<invoice_id>`.

---

## License

[MIT](./LICENSE)
