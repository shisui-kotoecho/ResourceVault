#!/bin/sh
set -eu

STORAGE_DIR="${STORAGE_LOCAL_PATH:-/data/storage}"
mkdir -p "$STORAGE_DIR"

if [ ! -w "$STORAGE_DIR" ]; then
  echo "[entrypoint] ERROR: Storage path '$STORAGE_DIR' is not writable by $(id -un)." >&2
  exit 1
fi

is_enabled() {
  case "${1:-true}" in
    false|FALSE|False|0) return 1 ;;
    *) return 0 ;;
  esac
}

if [ -n "${DATABASE_URL:-}" ] && { is_enabled "${AUTO_MIGRATE:-true}" || is_enabled "${AUTO_SEED:-true}"; }; then
  echo "[entrypoint] Running database migrations and idempotent seed..."
  node /app/scripts/db-init.mjs
fi

echo "[entrypoint] Starting ResourceVault server on ${HOSTNAME:-0.0.0.0}:${PORT:-3000}..."
exec node apps/web/server.js
