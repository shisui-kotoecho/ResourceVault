#!/usr/bin/env bash
set -euo pipefail

# ResourceVault Self-Hosted Restore Script (Docker Compose)
# Supports both AES-256-GCM encrypted (.enc) and legacy plaintext backups.
# Verifies SHA-256 checksums and decrypts/authenticates BEFORE touching PostgreSQL or storage.
#
# Usage:
#   ./infrastructure/scripts/restore.sh <backup_dir> [--key-file /secure/path/backup.key] [--yes]

BACKUP_DIR=""
KEY_FILE="${RV_BACKUP_KEY_FILE:-}"
AUTO_YES=""

while [ $# -gt 0 ]; do
  case "$1" in
    --key-file)
      KEY_FILE="${2:-}"
      shift 2
      ;;
    --key-file=*)
      KEY_FILE="${1#*=}"
      shift
      ;;
    --yes)
      AUTO_YES="--yes"
      shift
      ;;
    -*)
      echo "[restore] ERROR: Unknown option '$1'" >&2
      exit 1
      ;;
    *)
      if [ -z "${BACKUP_DIR}" ]; then
        BACKUP_DIR="$1"
      else
        echo "[restore] ERROR: Unexpected argument '$1'" >&2
        exit 1
      fi
      shift
      ;;
  esac
done

if [ -z "${BACKUP_DIR}" ]; then
  echo "Usage: $0 <backup_dir> [--key-file <path>] [--yes]" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CRYPTO_SCRIPT="${SCRIPT_DIR}/backup-crypto.mjs"

PG_CONTAINER="${RV_PG_CONTAINER:-resourcevault-postgres}"
PG_USER="${POSTGRES_USER:-resourcevault}"
PG_DB="${POSTGRES_DB:-resourcevault}"
STORAGE_VOLUME="${RV_STORAGE_VOLUME:-resourcevault_storage}"

IS_ENCRYPTED=0
if [ -f "${BACKUP_DIR}/postgres.dump.enc" ] || [ -f "${BACKUP_DIR}/storage.tar.gz.enc" ]; then
  IS_ENCRYPTED=1
fi

if [ ! -f "${BACKUP_DIR}/checksums.sha256" ]; then
  echo "[restore] ERROR: Missing checksums.sha256; refusing to restore unverified backup." >&2
  exit 1
fi

if [ "${IS_ENCRYPTED}" -eq 1 ]; then
  if [ ! -f "${BACKUP_DIR}/postgres.dump.enc" ] || [ ! -f "${BACKUP_DIR}/storage.tar.gz.enc" ]; then
    echo "[restore] ERROR: Encrypted backup directory must contain both postgres.dump.enc and storage.tar.gz.enc" >&2
    exit 1
  fi
  if [ -z "${KEY_FILE}" ] || [ ! -f "${KEY_FILE}" ]; then
    echo "[restore] ERROR: Encrypted backup requires --key-file <path> (or RV_BACKUP_KEY_FILE)." >&2
    exit 1
  fi
  if ! grep -Eq '^[a-fA-F0-9]{64}[[:space:]]+\*?postgres\.dump\.enc$' "${BACKUP_DIR}/checksums.sha256" || \
     ! grep -Eq '^[a-fA-F0-9]{64}[[:space:]]+\*?storage\.tar\.gz\.enc$' "${BACKUP_DIR}/checksums.sha256"; then
    echo "[restore] ERROR: checksums.sha256 must include valid entries for both postgres.dump.enc and storage.tar.gz.enc." >&2
    exit 1
  fi
else
  if [ ! -f "${BACKUP_DIR}/postgres.dump" ] || [ ! -f "${BACKUP_DIR}/storage.tar.gz" ]; then
    echo "[restore] ERROR: Backup directory must contain postgres.dump and storage.tar.gz" >&2
    exit 1
  fi
  if ! grep -Eq '^[a-fA-F0-9]{64}[[:space:]]+\*?postgres\.dump$' "${BACKUP_DIR}/checksums.sha256" || \
     ! grep -Eq '^[a-fA-F0-9]{64}[[:space:]]+\*?storage\.tar\.gz$' "${BACKUP_DIR}/checksums.sha256"; then
    echo "[restore] ERROR: checksums.sha256 must include valid entries for both postgres.dump and storage.tar.gz." >&2
    exit 1
  fi
fi

echo "[restore] Verifying SHA-256 checksums before decryption/restoration..."
(
  cd "${BACKUP_DIR}"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum -c checksums.sha256
  else
    shasum -a 256 -c checksums.sha256
  fi
)

STAGE_DIR=""
cleanup() {
  if [ -n "${STAGE_DIR}" ] && [ -d "${STAGE_DIR}" ]; then
    rm -rf "${STAGE_DIR}"
  fi
}
trap cleanup EXIT

if [ "${IS_ENCRYPTED}" -eq 1 ]; then
  STAGE_DIR="$(mktemp -d)"
  echo "[restore] Authenticating and decrypting AES-256-GCM backup archives before touching database..."
  node "${CRYPTO_SCRIPT}" decrypt --key-file "${KEY_FILE}" --input "${BACKUP_DIR}/postgres.dump.enc" --output "${STAGE_DIR}/postgres.dump" --label "postgres.dump"
  node "${CRYPTO_SCRIPT}" decrypt --key-file "${KEY_FILE}" --input "${BACKUP_DIR}/storage.tar.gz.enc" --output "${STAGE_DIR}/storage.tar.gz" --label "storage.tar.gz"
  RESTORE_DUMP="${STAGE_DIR}/postgres.dump"
  RESTORE_STORAGE_DIR="${STAGE_DIR}"
else
  RESTORE_DUMP="${BACKUP_DIR}/postgres.dump"
  RESTORE_STORAGE_DIR="$(cd "${BACKUP_DIR}" && pwd)"
fi

if [ "${AUTO_YES}" != "--yes" ]; then
  echo "WARNING: This will overwrite database '${PG_DB}' and volume '${STORAGE_VOLUME}'."
  printf "Type RESTORE to continue: "
  read -r CONFIRM
  if [ "${CONFIRM}" != "RESTORE" ]; then
    echo "[restore] Aborted."
    exit 1
  fi
fi

echo "[restore] Restoring PostgreSQL database '${PG_DB}'..."
docker exec -i "${PG_CONTAINER}" \
  pg_restore -U "${PG_USER}" -d "${PG_DB}" --clean --if-exists --no-owner --no-acl \
  < "${RESTORE_DUMP}"

echo "[restore] Restoring persistent storage volume '${STORAGE_VOLUME}'..."
docker run --rm \
  -v "${STORAGE_VOLUME}:/target" \
  -v "${RESTORE_STORAGE_DIR}:/backup:ro" \
  alpine:3.21 \
  sh -c "rm -rf /target/* /target/.[!.]* /target/..?* 2>/dev/null || true; tar -xzf /backup/storage.tar.gz -C /target"

echo "[restore] Complete. Start the web container (docker compose start web) to verify migrations and health."
