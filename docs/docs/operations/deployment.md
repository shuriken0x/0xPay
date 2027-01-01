---
title: Deployment
sidebar_position: 1
---

# Deployment

Deploying 0xPay consists of three simple steps:

1. Install Docker
2. Configure the application
3. Run the deployment

## Docker Installation

Docker (and Docker Compose) must be installed on both the **host machine** (used for building and deploying images) and the **target server** (used for running the services).

Both environments must also have access to the private container registry.

```shell
apt-get update

curl -fsSL https://get.docker.com | sh

docker login
```

> The `docker login` command is required to authenticate with the private container registry before building or deploying images.

## Configuration

Copy the example configuration file and populate your deployment settings:

```shell
cp settings.example.yaml settings.yaml
```

`settings.yaml` is the main configuration file of 0xPay. It defines:

- `sessionSecret` — secret used to sign Admin Console sessions.
- `masterSeed` — separate 64-character hex seed used for deterministic wallet derivation.
- `jwtPrivateKey` — private key used for signing internal tokens.
- `networks` — enabled blockchain networks and their RPC endpoints.
- `deployment.ssh` — target server SSH connection settings.
- `deployment.restic` — backup repository and credentials configuration.

> Never commit `settings.yaml`, `dev-settings.yaml`, `.env*`, or any keys/secrets to version control.

### Blockchain Networks

Each supported blockchain network must be configured individually.

```yaml
networks:
  tron:
    enabled: true
    rpcUrl: "https://..."
```

- `enabled` — Enables or disables the network.
- `rpcUrl` — RPC endpoint used to communicate with the blockchain.

Only enabled networks are initialized during startup.

## Provisioning & Deployment

On a fresh server, run initial provisioning first:

```shell
pnpm ops:setup
```

Then build the Docker images and deploy the application:

```shell
pnpm ops:build-images

pnpm ops:deploy
```

## DNS

Before starting the deployment, configure the following DNS A records:

- `<your-domain>` → `<server-ip>`
- `metrics.<your-domain>` → `<server-ip>`

## Local Development

To run 0xPay locally for development:

```shell
cp dev-settings.example.yaml dev-settings.yaml
pnpm install
pnpm dev:stack:infra
pnpm api:drizzle:migrate
pnpm dev
```

## Next Steps

Once the deployment is complete, open the Admin Console (`/admin`) and create your first Project to start accepting
payments.