---
title: Healthcheck
sidebar_position: 3
---


# Healthcheck

0xPay provides operational CLI commands and an HTTP health endpoint for monitoring a deployed instance.

## Remote Healthcheck

Run an end-to-end remote health verification against the target server:

```shell
pnpm ops:healthcheck
```

## Service Status

Inspect container health, active release tag, disk/memory usage, and uptime:

```shell
pnpm ops:status
```

## Logs

View service logs from the deployed stack:

```shell
pnpm ops:logs
```

## Database Inspection & Fixes

Run audited read-only SQL inspection or transactional data fixes with dry-run support:

```shell
pnpm ops:sql
```

## HTTP Health Endpoint

The API exposes a readiness/liveness endpoint for uptime monitors and load balancers:

```shell
GET /health
```