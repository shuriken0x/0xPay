#!/bin/sh
set -eu

COMPOSE_FILE=dev-docker-compose.yaml
COMPOSE_HTTPS_FILE=dev-docker-compose.https.yaml

compose() {
  if [ -n "${PROXY_HTTPS_PORT:-}" ]; then
    docker compose --env-file "$ENV_FILE" -p "$DEV_PROJECT_NAME" -f "$COMPOSE_FILE" -f "$COMPOSE_HTTPS_FILE" "$@"
  else
    docker compose --env-file "$ENV_FILE" -p "$DEV_PROJECT_NAME" -f "$COMPOSE_FILE" "$@"
  fi
}

load_env() {
  ENV_FILE=$(mktemp)
  trap 'rm -f "$ENV_FILE"' EXIT HUP INT TERM
  if [ -x node_modules/.bin/tsx ]; then
    TSX=node_modules/.bin/tsx
  else
    TSX="corepack pnpm exec tsx"
  fi
  if ! $TSX tools/dev-stack-config.ts >"$ENV_FILE"; then
    echo "Cannot start the development stack: invalid or incomplete dev-settings.yaml" >&2
    exit 1
  fi
  set -a
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  set +a
}

start_infra() {
  mkdir -p media
  if [ -n "${PROXY_HTTPS_PORT:-}" ] && { [ ! -f .dev-certs/dev-cert.pem ] || [ ! -f .dev-certs/dev-key.pem ]; }; then
    sh tools/dev-certs.sh
  fi
  compose up -d
  compose up -d --wait postgres redis
}

case "${1:-}" in
  infra)
    load_env
    start_infra
    ;;
  up)
    load_env
    start_infra
    echo "Infrastructure is ready. Starting API and web in the foreground."
    trap - EXIT HUP INT TERM
    rm -f "$ENV_FILE"
    exec pnpm dev
    ;;
  down)
    load_env
    compose down
    ;;
  certs)
    load_env
    exec sh tools/dev-certs.sh
    ;;
  healthcheck)
    load_env
    curl --noproxy '*' --fail --silent --show-error "http://127.0.0.1:${API_PORT}/health" >/dev/null
    curl --noproxy '*' --fail --silent --show-error "$DEV_PROXY_URL/" >/dev/null
    if [ -n "${PROXY_HTTPS_PORT:-}" ]; then
      if command -v mkcert >/dev/null 2>&1 && [ -f "$(mkcert -CAROOT)/rootCA.pem" ]; then
        curl --noproxy '*' --fail --silent --show-error --cacert "$(mkcert -CAROOT)/rootCA.pem" "$DEV_PROXY_HTTPS_URL/" >/dev/null
      else
        curl --noproxy '*' --fail --silent --show-error -k "$DEV_PROXY_HTTPS_URL/" >/dev/null
      fi
      echo "Development stack is healthy at $DEV_PROXY_URL and $DEV_PROXY_HTTPS_URL"
    else
      echo "Development stack is healthy at $DEV_PROXY_URL"
    fi
    ;;
  reset-db)
    load_env
    start_infra
    trap - EXIT HUP INT TERM
    rm -f "$ENV_FILE"
    exec pnpm --filter @app/api run dev:db:reset
    ;;
  exec)
    shift
    load_env
    trap - EXIT
    rm -f "$ENV_FILE"
    exec "$@"
    ;;
  *)
    echo "Usage: $0 {up|infra|down|certs|healthcheck|reset-db|exec <command>}" >&2
    exit 2
    ;;
esac
