#!/bin/sh
set -eu
pnpm verify
if [ "${SKIP_INTEGRATION:-0}" = "1" ]; then
  echo "Skipping integration and E2E tests because SKIP_INTEGRATION=1"
  exit 0
fi
ENV_FILE=$(mktemp)
trap 'rm -f "$ENV_FILE"' EXIT HUP INT TERM
if [ -x node_modules/.bin/tsx ]; then
  node_modules/.bin/tsx tools/dev-stack-config.ts >"$ENV_FILE"
else
  pnpm exec tsx tools/dev-stack-config.ts >"$ENV_FILE"
fi
# shellcheck disable=SC1090
. "$ENV_FILE"
docker compose --env-file "$ENV_FILE" -p "$DEV_PROJECT_NAME" -f dev-docker-compose.yaml up -d --wait postgres redis
pnpm run test:db:recreate
pnpm run test:int
pnpm run test:e2e
if [ "${RUN_WEB_E2E:-0}" = "1" ]; then
  pnpm run test:e2e:web
fi
