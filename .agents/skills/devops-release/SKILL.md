---
name: devops-release
description: Build, push, deploy, roll back, compress static assets, back up databases, and run QEMU/KVM release verification for 0xPay.
metadata:
  short-description: Release, deployment, rollback, static compression, backup, and VM test runbook
---

# DevOps & Release Runbook

Use this skill when building release images, deploying to staging/production, rolling back, compressing static assets, taking database backups, or testing deployment scripts in a local VM.

## Step 1: Pre-release checks

Run full local verification and ensure there is no migration drift:

```sh
pnpm verify
pnpm api:drizzle:check
```

## Step 2: Build and push images

```sh
pnpm ops:build-images
```

## Step 3: Deploy (with automatic healthcheck)

```sh
pnpm ops:deploy
```

- Incremental static asset gzip pre-compression runs automatically during `ops:deploy` (removing orphaned `.gz` files and keeping `u=rwX,go=rX` permissions for `nginx`); skip with `--no-compress-static` or force full re-compression with `--force-compress-static`.
- Pre-deploy database migrations run automatically inside the new `api` image (`--migrate-only`) before restarting services; skip with `--no-migrate` only when explicitly needed.
- Post-deploy healthchecks run automatically. On `compose up` or healthcheck failure, `ops:deploy` automatically rolls back to `.last-good-tag` using `.docker-compose.prev.yaml` and exits non-zero; skip automatic rollback with `--no-rollback`.
- Old unused `api` and `web` image tags are pruned automatically after a healthy deploy (keeping the newest 5); skip with `--no-cleanup` or run manually via `pnpm ops:cleanup -- --keep <count>`.
- Skip the post-deploy healthcheck only when explicitly needed:

  ```sh
  pnpm ops:deploy --no-healthcheck
  ```

- Roll back to a previous release tag:

  ```sh
  pnpm ops:deploy --tag <prev-sha>
  ```

- Inspect active release tag, Compose status, and host resources:

  ```sh
  pnpm ops:status
  ```

- Stream container logs:

  ```sh
  pnpm ops:logs -- -n 200 -f api web
  ```

## Step 4: Database backups & cutover snapshots

- Live backup (default, keeps services running):

  ```sh
  pnpm ops:dump
  ```

- Cold snapshot (stops services during dump):

  ```sh
  pnpm ops:dump --stop
  ```

- Server migration cutover (stops services and leaves them stopped):

  ```sh
  pnpm ops:dump --keep-stopped
  ```

## Step 5: Local QEMU/KVM verification

Verify deployment scripts end-to-end inside a disposable local VM:

```sh
pnpm ops:vm:test
```
