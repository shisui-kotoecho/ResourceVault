#!/usr/bin/env bash
set -euo pipefail

# ResourceVault Self-Hosted Backup Script (Docker Compose)
# Creates a timestamped directory (never overwriting existing backups) containing:
#   Encrypted mode (--key-file <path> or RV_BACKUP_KEY_FILE):
#     - postgres.dump.enc    (AES-256-GCM authenticated encrypted pg_dump)
#     - storage.tar.gz.enc   (AES-256-GCM authenticated encrypted /data/storage tarball)
#     - checksums.sha256     (integrity manifest)
#     - manifest.json
#   Legacy unencrypted mode (no key file):
#     - postgres.dump, storage.tar.gz, checksums.sha256, manifest.json
#
# Usage:
#   ./infrastructure/scripts/backup.sh [backup_root_dir] [--key-file /secure/path/backup.key]

BACKUP_ROOT="./backups"
KEY_FILE="${RV_BACKUP_KEY_FILE:-}"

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
    -*)
      echo "[backup] ERROR: Unknown option '$1'" >&2
      exit 1
      ;;
    *)
      BACKUP_ROOT="$1"
      shift
      ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CRYPTO_SCRIPT="${SCRIPT_DIR}/backup-crypto.mjs"

PG_CONTAINER="${RV_PG_CONTAINER:-resourcevault-postgres}"
PG_USER="${POSTGRES_USER:-resourcevault}"
PG_DB="${POSTGRES_DB:-resourcevault}"
STORAGE_VOLUME="${RV_STORAGE_VOLUME:-resourcevault_storage}"

mkdir -p "${BACKUP_ROOT}"
RESOLVED_ROOT="$(cd "${BACKUP_ROOT}" && pwd)"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_DIR="${RESOLVED_ROOT}/resourcevault-${TIMESTAMP}"

# Never overwrite an existing backup directory
if [ -e "${OUT_DIR}" ]; then
  SUFFIX="$(node -e "console.log(require('crypto').randomBytes(3).toString('hex'))")"
  OUT_DIR="${RESOLVED_ROOT}/resourcevault-${TIMESTAMP}-${SUFFIX}"
fi

if [ -n "${KEY_FILE}" ]; then
  if [ ! -f "${KEY_FILE}" ]; then
    echo "[backup] ERROR: Backup key file not found: '${KEY_FILE}'" >&2
    exit 1
  fi
  RESOLVED_KEY="$(cd "$(dirname "${KEY_FILE}")" && pwd)/$(basename "${KEY_FILE}")"
  case "${RESOLVED_KEY}" in
    "${RESOLVED_ROOT}"/*|"${RESOLVED_ROOT}")
      echo "[backup] ERROR: Backup key file '${RESOLVED_KEY}' must NEVER be stored inside backup directory '${RESOLVED_ROOT}'." >&2
      exit 1
      ;;
  esac
fi

mkdir -p "${OUT_DIR}"

STAGE_DIR=""
cleanup() {
  if [ -n "${STAGE_DIR}" ] && [ -d "${STAGE_DIR}" ]; then
    rm -rf "${STAGE_DIR}"
  fi
}
trap cleanup EXIT

if [ -n "${KEY_FILE}" ]; then
  STAGE_DIR="$(mktemp -d)"
  WORK_DIR="${STAGE_DIR}"
else
  WORK_DIR="${OUT_DIR}"
fi

echo "[backup] Dumping PostgreSQL database '${PG_DB}' from container '${PG_CONTAINER}'..."
docker exec -i "${PG_CONTAINER}" \
  pg_dump -U "${PG_USER}" -d "${PG_DB}" --format=custom --no-owner --no-acl \
  > "${WORK_DIR}/postgres.dump"

echo "[backup] Archiving persistent storage volume '${STORAGE_VOLUME}'..."
docker run --rm \
  -v "${STORAGE_VOLUME}:/source:ro" \
  -v "${WORK_DIR}:/backup" \
  alpine:3.21 \
  tar -czf /backup/storage.tar.gz -C /source .

if [ -n "${KEY_FILE}" ]; then
  echo "[backup] Encrypting backup archives at rest (AES-256-GCM + HKDF-SHA256)..."
  node "${CRYPTO_SCRIPT}" encrypt --key-file "${RESOLVED_KEY}" --input "${WORK_DIR}/postgres.dump" --output "${OUT_DIR}/postgres.dump.enc" --label "postgres.dump"
  node "${CRYPTO_SCRIPT}" encrypt --key-file "${RESOLVED_KEY}" --input "${WORK_DIR}/storage.tar.gz" --output "${OUT_DIR}/storage.tar.gz.enc" --label "storage.tar.gz"

  echo "[backup] Writing SHA-256 checksums..."
  (
    cd "${OUT_DIR}"
    if command -v sha256sum >/dev/null 2>&1; then
      sha256sum postgres.dump.enc storage.tar.gz.enc > checksums.sha256
    else
      shasum -a 256 postgres.dump.enc storage.tar.gz.enc > checksums.sha256
    fi
  )

  cat > "${OUT_DIR}/manifest.json" <<EOF
{
  "service": "resourcevault",
  "createdAt": "${TIMESTAMP}",
  "database": "${PG_DB}",
  "storageVolume": "${STORAGE_VOLUME}",
  "encrypted": true,
  "cipher": "aes-256-gcm-chunked-v1",
  "files": ["postgres.dump.enc", "storage.tar.gz.enc", "checksums.sha256"]
}
EOF
else
  echo "[backup] WARNING: Creating UNENCRYPTED backup. Pass --key-file <path> (or set RV_BACKUP_KEY_FILE) for AES-256-GCM encryption at rest." >&2
  echo "[backup] Writing SHA-256 checksums..."
  (
    cd "${OUT_DIR}"
    if command -v sha256sum >/dev/null 2>&1; then
      sha256sum postgres.dump storage.tar.gz > checksums.sha256
    else
      shasum -a 256 postgres.dump storage.tar.gz > checksums.sha256
    fi
  )

  cat > "${OUT_DIR}/manifest.json" <<EOF
{
  "service": "resourcevault",
  "createdAt": "${TIMESTAMP}",
  "database": "${PG_DB}",
  "storageVolume": "${STORAGE_VOLUME}",
  "encrypted": false,
  "files": ["postgres.dump", "storage.tar.gz", "checksums.sha256"]
}
EOF
fi

echo "[backup] Complete: ${OUT_DIR}"
