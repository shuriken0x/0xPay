# `@app/e2e` — End-to-End Test Suite

Reusable Playwright E2E testing suite for the `0xPay` monorepo.

## Architecture

- `src/harness/` — **Project-agnostic harness** (copy-pasteable to other monorepos):
  - `ports.ts` — Ephemeral TCP port allocation (`node:net`).
  - `db-pool.ts` — PostgreSQL template database creation, cloning, table truncation, and teardown with strict `_test` guard.
  - `redis-pool.ts` — Per-worker Redis DB flushing.
  - `proxy-server.ts` — Zero-dependency HTTP, WebSocket (`upgrade`), and static media reverse proxy.
  - `process-manager.ts` — Spawns API/Web child processes with rolling output tail capture, health polling, and clean teardown.
  - `ux-checks.ts` — Project-agnostic UX helpers (`expectNoHorizontalOverflow`, CLS tracking, axe accessibility scans, CDP network throttling, console/page error collector).
  - `fake-camera.ts` — Simulates `navigator.mediaDevices.getUserMedia` with a canvas-backed image stream or camera `DOMException` for WebRTC/camera specs.
  - `create-e2e-test.ts` — Generic Playwright fixture factory managing per-worker isolation, attach mode (`E2E_ATTACH_URL`), and per-test state reset.
- `src/project/` — **Thin `0xPay` glue**:
  - `config.ts` — Reads `dev-settings.yaml`, paths, and `PRESERVE_TABLES`.
  - `global-setup.ts` / `global-teardown.ts` — Verifies infra & build artifacts, builds/drops the template DB.
  - `session-auth.ts` — Direct DB session injection with `cookie-signature`.
  - `seeders.ts` — Drizzle seed helpers (`createUser`, `createAdmin`, `createSupportChat`).
  - `test.ts` — Exports configured Playwright `test` and `expect` with `db`, `seed`, and `loginAs`.
- `src/specs/` — Reference E2E specs (`smoke`, `auth-invariant`, `realtime`).

## Prerequisites

1. Start local infrastructure (PostgreSQL, Redis):
   ```bash
   pnpm dev:stack:infra
   ```
2. Build API and Web production bundles:
   ```bash
   pnpm build
   ```
3. Ensure Chromium is installed for Playwright:
   ```bash
   pnpm --filter @app/e2e exec playwright install chromium
   ```

## Commands

Run the full isolated E2E suite (clones a template DB per worker, allocates free ports, spawns API/Web/Proxy):

```bash
pnpm test:e2e:web
```

Run in interactive UI mode:

```bash
pnpm test:e2e:web:ui
```

Attach to an already running dev stack instead of spawning services:

```bash
E2E_ATTACH_URL=http://localhost:8010 pnpm test:e2e:web
```

Useful environment variables:

- `E2E_WORKERS` — Number of parallel Playwright workers (default: `2`).
- `E2E_KEEP_DBS=1` — Keep template and worker test databases after the run for debugging.
- `E2E_ATTACH_URL` — Run specs against an existing stack URL.
- `E2E_RESET_IN_ATTACH=1` — Allow per-test truncation/flush even when `E2E_ATTACH_URL` is set.

## Porting to a New Monorepo

1. Copy `apps/e2e/src/harness/` as-is into the new project.
2. Replace `src/project/config.ts` with the new project's settings loader, migration folder, and `PRESERVE_TABLES`.
3. Update `src/project/global-setup.ts` to run the new project's migrations and build-artifact checks.
4. Update `src/project/session-auth.ts` to match the new project's session table and cookie signing format.
5. Update `src/project/seeders.ts` and `src/project/test.ts` with the new project's Drizzle schema and API/Web start commands.
6. Write specs in `src/specs/` using `import { expect, test } from "../project/test"`.
