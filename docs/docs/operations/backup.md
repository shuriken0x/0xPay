---
title: Backup
sidebar_position: 2
---

# Backup

0xPay uses **Restic** to manage encrypted snapshots of PostgreSQL and the media volume. Configure
`deployment.restic` in `settings.yaml` before running backup commands.

## Dump

Create an online snapshot without stopping running services:

```shell
pnpm ops:dump
```

Create a cold zero-write snapshot (stops services during the dump and restarts them afterwards):

```shell
pnpm ops:dump -- --stop
```

Create a cold snapshot for migration and leave services stopped:

```shell
pnpm ops:dump -- --keep-stopped
```

## Restore

Restore PostgreSQL and the media volume from a Restic snapshot:

```shell
pnpm ops:restore
```

## Prune

Prune old Restic snapshots according to your retention policy:

```shell
pnpm ops:prune
```