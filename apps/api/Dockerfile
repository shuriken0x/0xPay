# Build from the repository root:
#   docker build -f apps/api/Dockerfile -t 0xpay-api .

FROM node:26.5-alpine AS deps

# pnpm 12 is a native executable (no Node.js needed): take the musl build from the official image.
# Keep this tag in sync with "packageManager" in package.json.
COPY --from=ghcr.io/pnpm/pnpm:12-alpine /opt/pnpm /opt/pnpm
RUN for bin in pnpm pn pnpx pnx; do ln -s "/opt/pnpm/$bin" "/usr/local/bin/$bin"; done \
    && pnpm -v

USER node
WORKDIR /app

# Keep dependency manifests stable so the pnpm store layer stays cacheable.
COPY --chown=node:node package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY --chown=node:node apps/api/package.json apps/api/
COPY --chown=node:node apps/web/package.json apps/web/
COPY --chown=node:node apps/e2e/package.json apps/e2e/
COPY --chown=node:node libs/share/package.json libs/share/
COPY --chown=node:node libs/mq/package.json libs/mq/
COPY --chown=node:node libs/chains/package.json libs/chains/
COPY --chown=node:node tools/devops/package.json tools/devops/
RUN --mount=type=cache,id=pnpm,target=/var/cache/pnpm,uid=1000,gid=1000 \
    pnpm install --filter @app/api... --filter . --store-dir /var/cache/pnpm --frozen-lockfile --prefer-offline --ignore-scripts \
    && pnpm install --filter @app/api... --filter . --store-dir /var/cache/pnpm --frozen-lockfile --prefer-offline

FROM deps AS prod-deps

# Prepare a self-contained production node_modules tree for @app/api before copying source code
# so code-only changes reuse this cached layer.
RUN --mount=type=cache,id=pnpm,target=/var/cache/pnpm,uid=1000,gid=1000 \
    pnpm --filter @app/api --prod deploy /app/deploy --legacy --store-dir /var/cache/pnpm --prefer-offline

FROM deps AS build

COPY --chown=node:node tsconfig.base.json turbo.json ./
# Only the libraries api depends on: changes in the others don't invalidate the build cache
COPY --chown=node:node libs/share ./libs/share
COPY --chown=node:node libs/mq ./libs/mq
COPY --chown=node:node libs/chains ./libs/chains
COPY --chown=node:node apps/api ./apps/api

ENV NODE_ENV=production
# Production rspack bundle
RUN pnpm exec turbo run build --filter=@app/api

FROM node:26.5-alpine AS production

USER node
WORKDIR /app

# Production dependencies (cached independently of application source changes)
COPY --chown=node:node --from=prod-deps /app/deploy/package.json ./package.json
COPY --chown=node:node --from=prod-deps /app/deploy/node_modules ./node_modules

# Compiled bundle and Drizzle migrations
COPY --chown=node:node --from=build /app/apps/api/dist ./dist
COPY --chown=node:node --from=build /app/apps/api/src/db/migrations/drizzle ./src/db/migrations/drizzle

ENV NODE_ENV=production
HEALTHCHECK --interval=5s --timeout=5s --start-period=15s --retries=12 CMD wget -q -O /dev/null http://127.0.0.1:8000/health || exit 1
CMD ["node", "--enable-source-maps", "--max-old-space-size=4096", "dist/main.js"]
EXPOSE 8000
