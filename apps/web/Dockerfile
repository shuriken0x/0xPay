FROM node:26.5-alpine AS deps

COPY --from=ghcr.io/pnpm/pnpm:12-alpine /opt/pnpm /opt/pnpm
RUN for bin in pnpm pn pnpx pnx; do ln -s "/opt/pnpm/$bin" "/usr/local/bin/$bin"; done \
    && pnpm -v

USER node
WORKDIR /app

COPY --chown=node:node package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY --chown=node:node apps/api/package.json apps/api/
COPY --chown=node:node apps/web/package.json apps/web/
COPY --chown=node:node apps/e2e/package.json apps/e2e/
COPY --chown=node:node libs/share/package.json libs/share/
COPY --chown=node:node libs/mq/package.json libs/mq/
COPY --chown=node:node libs/chains/package.json libs/chains/
COPY --chown=node:node tools/devops/package.json tools/devops/
RUN --mount=type=cache,id=pnpm,target=/var/cache/pnpm,uid=1000,gid=1000 \
    pnpm install --filter @app/web... --filter . --store-dir /var/cache/pnpm --frozen-lockfile --prefer-offline

FROM deps AS build

COPY --chown=node:node tsconfig.base.json turbo.json ./
COPY --chown=node:node libs/share ./libs/share
COPY --chown=node:node apps/web ./apps/web

ENV NEXT_TELEMETRY_DISABLED=1
ENV NODE_ENV=production
RUN pnpm exec turbo run build --filter=@app/web

FROM node:26.5-alpine AS production

USER node
WORKDIR /app

COPY --chown=node:node --from=build /app/apps/web/.next/standalone ./
COPY --chown=node:node --from=build /app/apps/web/.next/static ./apps/web/.next/static

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
HEALTHCHECK --interval=5s --timeout=5s --start-period=15s --retries=12 CMD wget -q -O /dev/null http://127.0.0.1:3000/ || exit 1
CMD ["node", "apps/web/server.js"]
EXPOSE 3000
