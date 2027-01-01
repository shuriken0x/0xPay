---
name: prod-ops
description: Safe production diagnostics, read-only SQL inspection, transactional data fixes with dry-run and apply via pnpm ops:sql, and repeatable maintenance guidance for 0xPay.
metadata:
  short-description: Safe production diagnostics and SQL ops
---

# Production operations (`prod-ops`)

Use audited `pnpm ops:*` scripts for all production interaction. Direct `ssh` and `scp` commands are blocked by the workspace safety hook (`.agents/hooks/pre-tool-safety.mjs`).

## Read-only diagnostics

These commands are non-mutating and allowed without extra confirmation:

```bash
# Container health, active release tag, disk, memory, uptime
pnpm ops:status

# Service logs
pnpm ops:logs api --tail 100
pnpm ops:logs web --since 30m

# Full stack healthcheck
pnpm ops:healthcheck

# Read-only SQL query (default mode: BEGIN TRANSACTION READ ONLY ... ROLLBACK)
pnpm ops:sql "SELECT count(*) FROM public.\"user\";"
pnpm ops:sql --read-only --file ./inspect.sql
```

`--read-only` is enforced both by PostgreSQL (`PGOPTIONS='-c default_transaction_read_only=on'`) and by wrapping the query in `BEGIN TRANSACTION READ ONLY; ... ROLLBACK;`. Any attempt to override read-only mode (e.g. `READ WRITE` or `default_transaction_read_only`) is rejected before connecting.

## Safe data-fix workflow

For one-off production data corrections, always use a `.sql` file with verification queries and test it with `--dry-run` before applying:

1. **Write `fix.sql`** containing both the mutation and a verification `SELECT` (or `RETURNING` clause) so you can inspect the exact effect:
   ```sql
   UPDATE public.some_table
   SET status = 'active'
   WHERE id = '...'
   RETURNING id, status;

   SELECT count(*) AS remaining
   FROM public.some_table
   WHERE status = 'pending';
   ```

2. **Run a dry-run** (executes inside `BEGIN; ... ROLLBACK;` with `ON_ERROR_STOP=1`):
   ```bash
   pnpm ops:sql --dry-run --file fix.sql
   ```
   Review the output with the user and confirm row counts and returned values match expectations.

3. **Apply atomically** (executes inside `BEGIN; ... COMMIT;` with `ON_ERROR_STOP=1`):
   ```bash
   pnpm ops:sql --apply --file fix.sql
   ```
   This triggers the safety hook's `force_ask` confirmation before running. Inline queries are disallowed in `--dry-run` and `--apply` modes; `--file` is required.

4. **Clean up temporary SQL files** once applied unless the file is intentionally kept as an auditable artifact.

## Repeatable seeding & business-logic maintenance

- Do **not** use raw SQL for complex domain invariants, multi-table state transitions, or repeatable seeding.
- Instead, write an idempotent TypeScript script in `apps/api/scripts/`, test it against an isolated `_test` database, and run it through the proper application context.
- For schema changes, always use Drizzle migrations (`pnpm api:drizzle:generate`, `pnpm api:drizzle:check`) rather than `pnpm ops:sql`.

## Guardrail summary

- **Blocked (`deny`)**: raw `ssh` / `scp` commands, destructive `docker compose down -v`, forbidden package managers, `settings.yaml` deletion/truncation.
- **Confirmed (`force_ask`)**: `pnpm ops:deploy` (non-local), `pnpm ops:restore`, `pnpm ops:prune`, `pnpm ops:cleanup`, `pnpm ops:setup`, `pnpm ops:sql --apply`.
- **Allowed (`allow`)**: `pnpm ops:status`, `pnpm ops:logs`, `pnpm ops:healthcheck`, `pnpm ops:dump`, `pnpm ops:sql` (default/`--read-only`/`--dry-run`), `pnpm ops:deploy:local`, `pnpm ops:deploy --local`, `pnpm ops:vm:*`.
