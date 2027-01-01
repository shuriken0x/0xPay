---
name: typescript-web-monorepo
description: Work efficiently in TypeScript web monorepositories with separate applications and shared packages. Use when adding or modifying backend, frontend, shared contracts, persistence, queues, or tests.
metadata:
  short-description: TypeScript monorepo workflow, pagination, persistence, and API conventions
---

# TypeScript web monorepo

Use this skill for reusable workflow. Read the repository's applicable `AGENTS.md` files first because they define local
boundaries and requirements.

When project architecture, backend/frontend foundations, database/queue setup, testing, or deployment details are unclear,
consult the [Project documentation index](../../../docs/README.md) first to locate the relevant guide in `docs/`.

For union branching, follow [TypeScript core](references/typescript-core.md).

## Discovery and reuse

- Start with `git status`, the nearest `AGENTS.md`, the target package, and focused `rg` searches for callers, types,
  tests, and analogous implementations.
- Prefer `rg` for text search, `fd` / `fdfind` for filenames, and `ast-grep` for syntax-aware TypeScript or JSX searches
  and rewrites. Avoid broad repository dumps.
- Reuse existing services, hooks, schemas, API clients, UI primitives, persistence helpers, queue contracts, and test
  fixtures before creating new abstractions.
- Treat tests, migrations, and existing callers as part of the feature contract. Keep changes narrow and avoid unrelated
  refactors.

## Package management and linting

- Use the pinned `packageManager` pnpm version and the workspace manifest. Prefer `pnpm install --frozen-lockfile`,
  `pnpm --filter <workspace> run <script>`, and `pnpm exec <tool>`.
- Respect the repository's package-manager guard. Do not replace pnpm commands with npm, yarn, bun, or `npx`. When pnpm
  is unavailable, install or activate the pinned pnpm version (note that Node 25+ no longer bundles Corepack by default).
- Use `workspace:*` for local packages and keep the lockfile and `package.json` files in sync.
- Run the narrowest package or file ESLint command before broader checks. Keep TypeScript, React, Next.js, hooks,
  accessibility, and Prettier rules in the shared flat config.

## Package boundaries

Use the [shared package guide](references/shared.md) when defining cross-package contracts or entry points.
Follow the [client API guide](references/client-api.md) when changing request helpers.

- Keep backend feature logic in the backend application that owns it.
- Keep shared Drizzle tables, entities, schemas, enums, and contracts in the shared package. Do not duplicate API types
  across applications.
- Keep reusable UI primitives separate from route-specific composition.
- Treat the client library as the home for browser/server API clients, shared UI primitives (such as shadcn components),
  hooks, and generic domain-free utilities. Keep domain state, workflows, and business rules in the owning app.
- Search the client package for an existing helper or primitive before adding one, and preserve its browser/server and
  typing boundaries.

## Local environment

For starting the development stack, ports from `dev-settings.yaml`, running several projects at once, and test databases,
read [Development environment](../../../docs/development-environment.md). Never hardcode ports in code or tests.

## Frontend styling and components

For safe areas, viewport sizing, toasts, and responsive layout checks, read [Frontend core](references/frontend-core.md).
For locale selection, translated messages, and display formatting, read [Internationalization](references/i18n.md).

- Use Tailwind CSS and the project's shadcn theme/components as the default UI foundation. Preserve existing tokens,
  variants, accessibility behavior, and composition patterns.
- Create a custom composable component when shadcn primitives cannot express the interaction cleanly; use custom CSS or
  CSS modules only for rules Tailwind cannot express cleanly (browser overrides, complex animations, third-party markup).
- Inspect nearby pages and the shared UI package before adding a component or styling pattern.

## Client state and server state

- Use TanStack Query for server state (API data, caching, mutations, retries, pagination, invalidation). Do not duplicate
  API responses in Zustand stores.
- Use Zustand for shared browser-only state (UI preferences, transient workflows, client feature flags): one store per
  client domain, serializable state, named actions, typed selectors.
- Keep component-only state local; use URL query parameters for shareable filters, sorting, and pagination.
- In Next.js App Router, Server Components must not read or write Zustand stores or browser storage. Handle Zustand
  `persist` rehydration explicitly to avoid hydration mismatches.
- Keep query keys, query functions, and mutation invalidation rules close to the feature that owns the API data.

## API conventions and domain aggregates

Follow [Action-oriented API conventions](references/api-conventions.md) for routes, controller layout, and validation,
and [Backend errors and logging](references/backend-errors-and-logging.md) for domain errors, RFC 9457 Problem Details,
and structured logging.

- Define independent domain aggregate tables in the shared package and expose plain entity types without relations.
  Service return types add the bounded relations actually loaded; backend CRUD methods return the consistently loaded
  bounded aggregate (loading the post-mutation aggregate inside the same transaction).
- Keep large child collections (messages, activity feeds) in separate controllers with their own validated query DTOs
  and keyset cursor pagination — never load unbounded child collections on a parent `retrieve` or `list`.
- Keep domain errors independent of HTTP and localization: throw typed domain errors created with `ErrorFactory.create`,
  and map/localize them once at the transport boundary.
- Drizzle inferred types are the source for persistence fields; the query excludes secrets, and the client API declares
  the `Serialized<...>` response type (no Zod response schemas).

### Pagination and identifiers

- Ordinary domain tables use PostgreSQL `uuid` primary keys with a `uuidv7()` default.
- Use `OrderValue` from `@share` for sort direction in both TypeScript and Zod schemas — never define local unions.
- Each collection endpoint chooses **one** pagination style — do not make an entity or endpoint support both offset and
  cursor pagination.
- **Offset pagination (default):** use for standard `list` endpoints and admin tables with `createOffsetPaginationSchema`
  and `singleSortSchema` so `page` is bounded and sort fields are allowlisted and unambiguous. Always pair the requested
  sort with a unique tie-breaker (`id`) in the **same direction** (`ASC`/`ASC` or `DESC`/`DESC`), and build
  `OffsetPaginationMeta` via `createOffsetPaginationMeta`.
- **Cursor / keyset pagination (opt-in):** use only where concurrent inserts make offsets unstable (chat messages,
  histories, activity feeds) with `createCursorPaginationSchema` and `KeysetPaginationService`.
  - Bind every cursor to an endpoint/sort/filter scope, validate its decoded payload with Zod, and reject malformed or
    mismatched cursors with a validation error (never 500 or silent fallback to page 1).
  - Never truncate PostgreSQL `timestamptz` microsecond precision through JS `Date.toISOString()` when encoding keyset
    cursors — format timestamps with full microsecond precision in SQL and compare with PostgreSQL row-value tuples
    `(col, id) < ($1::timestamptz, $2::uuid)` backed by a matching composite B-tree index.
  - Return `PaginatedResponse<T, CursorPaginationMeta>` with bidirectional `nextCursor`/`previousCursor` and
    `hasNext`/`hasPrevious` flags; do not duplicate cursor fields outside `meta`.
- Keep filters feature-specific and explicitly validated; add range operators (`gt`/`gte`/`lt`/`lte`) only when endpoint
  semantics and indexes justify them.

## Persistence, raw SQL, and async work

- Read local migration and transaction rules before changing persistence. Apply schema changes through Drizzle
  migrations and review the generated SQL.
- For NestJS providers, lifecycle hooks, Drizzle transactions, and `pg-boss` workers, read
  [Backend core](references/backend-core.md). Keep queue names, payload types, retry policies, and worker lifecycle
  close to the owning feature.
- For raw SQL queries (`sql` template, `jsonb_to_record`, time series, and `// language=postgresql`), read
  [Raw SQL](references/sql.md).

## Money and decimal amounts

These rules apply across backend, frontend, and shared code. Read [Money, balances, and payouts](references/money.md)
before changing amount columns, balances, ledger entries, or payouts.

- Never store or calculate amounts, rates, or percentages in `number` (`Number()`, `parseFloat`, unary `+`, `Math.*`).
  Calculate only with `Numeric` from `@share` (do not import `decimal.js` elsewhere).
- Transfer and store amounts as decimal **strings** everywhere (API payloads, jobs, Socket.IO, forms, query caches,
  Zustand) and in PostgreSQL `numeric(precision, scale)` (or `numeric(78, 0)` + `bigint` for raw on-chain units).
- Validate untrusted amounts once in `@share` with `zNumeric()` checks (reject excess precision; never round user input).
  Keep full precision in intermediate calculations and round once at the end with `roundTo` and an explicit rounding
  mode (`ROUND_DOWN` for user payouts unless business rules say otherwise).
- The backend is authoritative; mutate balances inside transactions with row locks or conditional updates, and enforce
  idempotency keys on accruals and payouts. Format only at the display edge and never parse formatted text back.

## Comments and verification

- Write all code comments and JSDoc in **English**. Keep user-facing strings in the language of the surrounding feature.
- Comment complex or non-obvious modules, state machines, pipelines, and helpers (e.g. auth refresh/locks, TMA
  bootstrap, keyset pagination, file slots, financial rounding) with a concise JSDoc or block header explaining **what
  it is for** (intent, invariants, lifecycle constraints) and **how to use it** (entry point, contract, edge cases) so a
  reader or coding agent can understand and safely extend it without tracing every line. Skip redundant comments on
  self-explanatory code.
- Run the narrowest relevant typecheck, lint, and tests first; expand to workspace checks when changes cross package or
  integration boundaries.
- Run `shellcheck` on any added or modified shell scripts (`tools/*.sh` and git hooks); `sh` scripts must stay POSIX.
- Review `git diff`, confirm new files are tracked, and report which checks ran and which could not run.

## Tools

- Standard CLI utilities (`rg`, `fd`, `ast-grep`, `jq`, `yq`, `curl`, `psql`, `redis-cli`, `shellcheck`) and workspace
  commands (`pnpm`, `turbo`, `docker compose`) cover most tasks.
- When MCP servers are available in the active session (IDE refactoring/diagnostics, browser verification, database or
  container inspection, library docs), discover their current tool definitions first and use the smallest capability
  that directly helps — keep project code and docs independent of any single session's MCP list.
- Never point unfamiliar database tooling at production, and never remove Docker volumes or reset databases as a generic
  recovery step.