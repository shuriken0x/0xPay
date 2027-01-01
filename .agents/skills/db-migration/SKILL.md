---
name: db-migration
description: Create, review, and verify Drizzle PostgreSQL migrations for libs/share and apps/api, including _test database resets and drift checks.
metadata:
  short-description: Drizzle schema change, SQL review, drift check, and test DB verification runbook
---

# Database Migration Workflow

Use this skill whenever adding, modifying, or removing Drizzle tables, enums, indexes, or columns in `libs/share/src/lib/db/`.

## Step 1: Edit the schema

- Update Drizzle definitions under `libs/share/src/lib/db/`.
- Keep IDs using `uuidv7()` where existing tables do, and provide explicit defaults for new `NOT NULL` columns on populated tables.
- If a change affects file attachment slots or metadata, check corresponding definitions in `apps/api/src/modules/stored-file/`.

## Step 2: Generate the migration

```sh
pnpm api:drizzle:generate
```

This writes SQL migrations under `apps/api/src/db/migrations/drizzle/`.

## Step 3: Review the generated SQL

Inspect the newly generated `.sql` file before running tests:

- Confirm enum creations/alterations are safe and ordered properly.
- Check primary keys, foreign keys, `uuidv7()` defaults, and indexes.
- Verify new `NOT NULL` columns either have defaults or include a safe backfill statement.
- Avoid unintended table drops or destructive column renames.

## Step 4: Check for schema drift

```sh
pnpm api:drizzle:check
```

## Step 5: Recreate `_test` DBs and verify

Never run destructive resets against the development database. Verify against isolated `_test` databases:

```sh
pnpm test:db:recreate
pnpm test:int
```

## Deployment Note

- `apps/api/src/main.ts` executes `migrateDatabase()` on boot, so committed migrations under `apps/api/src/db/migrations/drizzle/` are applied automatically when the API starts in a new environment.
