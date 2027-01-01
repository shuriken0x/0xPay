---
name: e2e-debugging
description: Run, isolate, and debug Playwright E2E tests in apps/e2e across desktop and mobile projects using attach mode, kept DBs, videos, and traces.
metadata:
  short-description: Playwright E2E targeted runs, attach mode, traces, video, and mobile debugging
---

# E2E Debugging Runbook

Use this skill when diagnosing flaky or failing Playwright specs in `apps/e2e`.

## Prerequisites

Ensure local infrastructure is up and production build artifacts are current:

```sh
pnpm dev:stack:infra
pnpm build
```

Stale build artifacts are a common cause of unexpected failures; rebuild before assuming a test regression.

## Targeted spec runs

Run a single spec file or test pattern:

```sh
pnpm --filter @app/e2e exec playwright test src/specs/<spec-name>.spec.ts
pnpm --filter @app/e2e exec playwright test -g "<test title>"
```

## Mobile projects

```sh
pnpm test:e2e:web:mobile
pnpm test:e2e:web:safari
```

## Fast iteration with attach mode

Skip spawning fresh API/web processes by attaching to a running stack:

```sh
E2E_ATTACH_URL=http://localhost:<proxy-port> pnpm --filter @app/e2e exec playwright test src/specs/<spec-name>.spec.ts
```

Add `E2E_RESET_IN_ATTACH=1` if the database needs to be reset before the attached run.

## Inspecting worker databases

Keep isolated worker databases after a run so you can inspect rows directly:

```sh
E2E_KEEP_DBS=1 pnpm --filter @app/e2e exec playwright test src/specs/<spec-name>.spec.ts
```

## Video, HTML reports, and traces

Record video for a run:

```sh
pnpm test:e2e:web:video
```

Open the generated HTML report or inspect a trace zip:

```sh
pnpm --filter @app/e2e exec playwright show-report
pnpm --filter @app/e2e exec playwright show-trace <path-to-trace.zip>
```

## Common pitfalls

- **Infra not running**: run `pnpm dev:stack:infra` first (PostgreSQL, Redis, and CAPTCHA come from `dev-settings.yaml`).
- **Stale build output**: run `pnpm build` after changes to `apps/api`, `apps/web`, or `libs/*`.
- **Desktop-only test failing on mobile**: check whether the test should carry the `@desktop-only` tag.
