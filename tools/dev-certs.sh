#!/bin/sh
set -eu

if ! command -v mkcert >/dev/null 2>&1; then
  echo "mkcert is not installed or not in PATH. Install mkcert to generate local HTTPS certificates." >&2
  exit 1
fi

set -- localhost 127.0.0.1 ::1

if [ -n "${DEV_HTTPS_HOSTS:-}" ]; then
  OLD_IFS=$IFS
  IFS=,
  for host in $DEV_HTTPS_HOSTS; do
    if [ -n "$host" ]; then
      set -- "$@" "$host"
    fi
  done
  IFS=$OLD_IFS
else
  DETECTED_IP=""
  if command -v ip >/dev/null 2>&1; then
    DETECTED_IP=$(ip route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src") {print $(i+1); exit}}' || true)
  fi
  if [ -z "$DETECTED_IP" ] && command -v hostname >/dev/null 2>&1; then
    DETECTED_IP=$(hostname -I 2>/dev/null | awk '{print $1}' || true)
  fi
  if [ -n "$DETECTED_IP" ]; then
    set -- "$@" "$DETECTED_IP"
  fi
fi

mkdir -p .dev-certs

mkcert -cert-file .dev-certs/dev-cert.pem -key-file .dev-certs/dev-key.pem "$@"

CAROOT=$(mkcert -CAROOT)
echo "Generated local TLS certificate: .dev-certs/dev-cert.pem"
echo "Generated local TLS key:         .dev-certs/dev-key.pem"
echo "Hosts: $*"
echo "Root CA (for Desktop / iOS trust): ${CAROOT}/rootCA.pem"
