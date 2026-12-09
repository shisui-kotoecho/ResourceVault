# ResourceVault — Self-Hosting & Production Deployment Guide

ResourceVault is **self-host-first, zero-cost, and cloud-portable**. The exact same container image and environment variables run identically on a home server, a Linux VPS, or a public cloud container platform (Fly.io, Railway, Render, ECS, Kubernetes).

---

## 1. Architecture & Persistent Volumes

| Component                            | Default Image / Implementation                        | Persistent Volume / Data                                    |
| ------------------------------------ | ----------------------------------------------------- | ----------------------------------------------------------- |
| **Web & API App** (`web`)            | Multi-stage `node:22-alpine` non-root (`nextjs:1001`) | `rv_storage` mounted at `/data/storage`                     |
| **Database & FTS** (`postgres`)      | `postgres:17-alpine` (`tsvector` + `pg_trgm`)         | `rv_pgdata` mounted at `/var/lib/postgresql/data`           |
| **Optional Reverse Proxy** (`caddy`) | `caddy:2-alpine` (`--profile proxy`)                  | `rv_caddy_data`, `rv_caddy_config` (free Let's Encrypt TLS) |
| **Optional Dev Mail** (`mailpit`)    | `axllent/mailpit:latest` (`--profile dev-mail`)       | Ephemeral local SMTP inbox on `127.0.0.1:8025`              |

---

## 2. Quick Start — Personal Server (Docker Compose)

```bash
# 1. Clone and configure environment
git clone https://github.com/OWNER/ResourceVault.git ResourceVault
cd ResourceVault
cp .env.example .env

# 2. Generate a strong 64-hex-character AUTH_SECRET and update .env
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Edit `.env` to set:

- `AUTH_SECRET=<generated-64-char-secret>`
- `POSTGRES_PASSWORD=<strong-db-password>`
- `APP_URL=http://localhost:3000` (or `https://vault.example.com` behind TLS)
- `NEXT_PUBLIC_APP_URL=http://localhost:3000` (matching `APP_URL`)

Start the stack:

```bash
docker compose up -d --build
```

What happens automatically on first boot:

1. `postgres` initializes `rv_pgdata` and passes `pg_isready`.
2. `web` runs `/app/scripts/entrypoint.sh`, verifies `/data/storage` is writable, executes `/app/scripts/db-init.mjs` (`AUTO_MIGRATE=true`, `AUTO_SEED=true` — applying all Drizzle migrations `0000`+`0001` and idempotently seeding all 17 built-in resource types), and starts Next.js standalone on port `3000`.
3. Docker verifies readiness via `GET /api/health/ready`.

---

## 3. Production Hardening (VPS with Automatic HTTPS)

Use the production Compose overlay (`infrastructure/compose/docker-compose.prod.yml`):

- Removes host port exposure from PostgreSQL (strictly internal on `resourcevault_net`).
- Binds `web` to `127.0.0.1:3000` behind your reverse proxy (`ports: !override`).
- Enables structured JSON log rotation caps (`10m` x 5 files) and `TRUST_PROXY=true`.
- Defaults `AUTH_REQUIRE_EMAIL_VERIFICATION` to `true` for public multi-user security (set `AUTH_REQUIRE_EMAIL_VERIFICATION=false` in `.env` if deploying single-user without SMTP).

```bash
# Copy the tracked Caddyfile template to a local untracked file and set your domain:
cp infrastructure/docker/Caddyfile.example Caddyfile
# Edit ./Caddyfile with your domain name, then pass CADDYFILE_PATH=./Caddyfile:
CADDYFILE_PATH=./Caddyfile docker compose \
  -f docker-compose.yml \
  -f infrastructure/compose/docker-compose.prod.yml \
  --profile proxy \
  up -d --build
```

### Public Cloud Container Platforms (Fly.io, Railway, Render, ECS, Kubernetes)

Deploy the root `Dockerfile` directly and supply:

- `NODE_ENV=production`
- `DATABASE_URL=postgresql://<user>:<pass>@<pg-host>:5432/<db>?sslmode=require` (any PostgreSQL 16/17 with `pg_trgm`)
- `AUTH_SECRET=<32+ random chars>`
- `APP_URL=https://<your-domain>` & `NEXT_PUBLIC_APP_URL=https://<your-domain>`
- `TRUST_PROXY=true`
- Persistent volume mounted at `/data/storage` (`STORAGE_LOCAL_PATH=/data/storage`)
- `AUTO_MIGRATE=true`, `AUTO_SEED=true` (or run `node /app/scripts/db-init.mjs` as a one-off pre-deploy release job when scaling to multiple replicas, setting `AUTO_MIGRATE=false` on web replicas).

---

## 4. Environment Configuration Reference

| Variable                                                                       | Default                     | Production Requirement              | Purpose                                                                              |
| ------------------------------------------------------------------------------ | --------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------ |
| `APP_URL` / `NEXT_PUBLIC_APP_URL`                                              | `http://localhost:3000`     | Public HTTPS URL                    | Canonical origin for Better Auth cookies, CSRF & links                               |
| `DATABASE_URL`                                                                 | Local Compose URL           | **Required**                        | PostgreSQL 16/17 connection string (unset in non-prod falls back to embedded PGlite) |
| `AUTH_SECRET`                                                                  | Dev placeholder             | **Required (32+ chars)**            | Session signing & token encryption secret                                            |
| `AUTH_REQUIRE_EMAIL_VERIFICATION`                                              | `false`                     | `true` for public multi-user        | Keep `false` for zero-SMTP single-user local mode                                    |
| `EMAIL_PROVIDER`                                                               | `console`                   | `smtp` for multi-user               | `console` logs links locally; `smtp` sends via `nodemailer`                          |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Local Mailpit defaults      | Required when `EMAIL_PROVIDER=smtp` | Standard SMTP transport                                                              |
| `STORAGE_PROVIDER` / `STORAGE_LOCAL_PATH`                                      | `local` / `./.data/storage` | `/data/storage` (volume)            | Persistent file attachment & preview storage                                         |
| `AUTO_MIGRATE` / `AUTO_SEED`                                                   | `true` / `true`             | `true` (single-node)                | Auto-apply Drizzle migrations & 17 built-in types on boot                            |
| `TRUST_PROXY`                                                                  | `false`                     | `true` behind reverse proxy         | Respect `X-Forwarded-*` headers                                                      |

---

## 5. Health Check Probes

| Endpoint                | Behavior                                                                                                                           | Recommended Probe                                                            |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `GET /api/health`       | Returns `200` with `{ status: "ok" \| "degraded", checks: { app, database, storage } }` (add `?strict=true` for `503` on degraded) | Liveness probe / status inspection                                           |
| `GET /api/health/ready` | Returns `200` **only** when both PostgreSQL (`SELECT 1`) AND persistent storage volume writability succeed; otherwise `503`        | Docker `HEALTHCHECK`, Kubernetes readiness probe, load balancer target check |

---

## 6. Database Migrations & Upgrades

```bash
# Local / bare-metal upgrade
git pull
pnpm install --frozen-lockfile
pnpm db:init          # Runs Drizzle migrations + idempotent 17-type seed
pnpm build

# Docker Compose upgrade (ALWAYS back up first!)
./infrastructure/scripts/backup.sh
git pull
docker compose up -d --build
```

Manual migration commands:

```bash
pnpm db:migrate       # Apply pending SQL migrations (0000, 0001, ...)
pnpm db:seed          # Idempotently seed all 17 built-in resource types
pnpm db:init          # Wait for DB + migrate + seed (used by container entrypoint)
```

---

## 7. Encrypted Backup & Verified Restore Instructions

ResourceVault provides zero-cost, open-source authenticated encryption at rest (`infrastructure/scripts/backup-crypto.mjs`) using Node.js OpenSSL **AES-256-GCM** (chunked 64 KiB AEAD frames with **HKDF-SHA256** per-file subkeys and authenticated header/chunk-index/finality AAD). Existing unencrypted backups remain 100% supported for backward-compatible restores.

### Step 1 — Generate a Local 256-Bit Backup Encryption Key

Store the key file **outside** your `./backups` directory (the backup scripts refuse to run if the key file resides inside the backup directory):

```bash
# Linux / macOS (stores 0600 key outside backups/)
pnpm backup:keygen /etc/resourcevault/backup.key

# Windows PowerShell
pnpm backup:keygen C:\secrets\resourcevault-backup.key
```

### Step 2 — Create an Encrypted, Integrity-Verified Backup

Passing `--key-file` / `-KeyFile` (or setting `RV_BACKUP_KEY_FILE`) stages dumps in an ephemeral temp directory, writes `postgres.dump.enc`, `storage.tar.gz.enc`, `checksums.sha256`, and `manifest.json` (`"encrypted": true`), and deletes temporary plaintext immediately. Existing backup directories are **never overwritten**.

```bash
# Linux / macOS (recommended: encrypted at rest)
./infrastructure/scripts/backup.sh ./backups --key-file /etc/resourcevault/backup.key

# Windows PowerShell (recommended: encrypted at rest)
.\infrastructure\scripts\backup.ps1 -BackupRoot .\backups -KeyFile C:\secrets\resourcevault-backup.key

# Legacy unencrypted mode (backward compatible; emits warning)
./infrastructure/scripts/backup.sh ./backups
.\infrastructure\scripts\backup.ps1 -BackupRoot .\backups
```

### Step 3 — Verify & Restore From a Backup

Stop `web` so active PostgreSQL connections do not block `pg_restore --clean`. Both `restore.sh` and `restore.ps1` auto-detect encrypted (`.enc`) vs legacy plaintext archives, **verify SHA-256 checksums and authenticate every AES-256-GCM chunk BEFORE modifying PostgreSQL or storage**, and wipe temporary decrypted staging files on exit:

```bash
# Linux / macOS (encrypted backup)
docker compose stop web
./infrastructure/scripts/restore.sh ./backups/resourcevault-<timestamp> --key-file /etc/resourcevault/backup.key
docker compose start web

# Windows PowerShell (encrypted backup)
docker compose stop web
.\infrastructure\scripts\restore.ps1 -BackupDir .\backups\resourcevault-<timestamp> -KeyFile C:\secrets\resourcevault-backup.key
docker compose start web

# Verify encrypted archive integrity offline WITHOUT restoring
node infrastructure/scripts/backup-crypto.mjs verify --key-file /etc/resourcevault/backup.key --input ./backups/resourcevault-<timestamp>/postgres.dump.enc --label postgres.dump
```

### Key Recovery, Rotation & Loss Scenarios

- **Key Loss (Unrecoverable by Design):** ResourceVault uses true authenticated symmetric encryption with zero backdoors or escrow services. **If you lose the backup key file (`RVBK1:...`), encrypted archives created with that key are cryptographically unrecoverable.**
- **Recommended Key Escrow:** Immediately copy the generated `RVBK1:...` key string into at least **two independent offline/encrypted locations** (e.g., an encrypted password manager such as KeePassXC/Bitwarden plus a printed recovery sheet in a physical safe), **never** inside the same folder or cloud bucket as the encrypted backups.
- **Safe Key Rotation:** To rotate keys without breaking older archives, generate a new key file (e.g., `backup-2027.key`), label it with its effective date, archive the previous key safely until all backups encrypted under it expire, and point scheduled backups to the new key.
- **Compromised Key:** If a key is suspected compromised, rotate to a newly generated key immediately, create a fresh encrypted backup, and rotate `AUTH_SECRET` and active PATs if encrypted backups may also have been exfiltrated.

> **Multi-Device Sync After Restore**: If you restore an older database snapshot where `sync_changes.seq` is lower than a connected browser's cached cursor, `SyncService` detects `since > latestSeq` and returns `fullResyncRequired: true`, prompting clients to cleanly re-hydrate from the restored server state.

---

## 8. Server-Authoritative Synchronization Model

- **Authenticated Sync API**:
  - `GET /api/v1/workspaces/:wsId/sync/state` -> `{ workspaceId, latestSeq, serverTime }`
  - `GET /api/v1/workspaces/:wsId/sync/changes?since=<seq>&limit=<1..200>&includeEntities=true` -> ordered deltas + hydrated current snapshots (`resources`, `collections`, `tags`) + `hasMore` + `fullResyncRequired`.
- **Multi-Device & Multi-Session**: Clients poll gently while visible (`4s`), immediately catch up on tab focus/visibility/network-reconnect, and authenticate via Better Auth session cookies or scoped workspace-pinned PATs (`rv_live_...`).
- **Optimistic Concurrency (No Silent Overwrites)**: Resource mutations carry `expectedVersion`. Concurrent edits receive HTTP `409 VERSION_CONFLICT` with the server's latest entity so users explicitly choose **Reload latest version** or **Keep my changes**.
- **Network Failure Recovery**: Offline or transient network errors switch the dashboard into exponential-backoff retry mode (`2s -> 4s -> 8s -> 16s -> 30s`), show a non-intrusive status strip with manual **Retry sync**, preserve open unsaved form edits, and automatically catch up once connectivity returns.

---

## 9. Clean-Environment Installation Verification

Run the automated clean-environment verifier at any time (creates a fresh empty PostgreSQL 17 DB + fresh temp storage directory, runs migrations & idempotent seed, tests storage health, local zero-SMTP registration/login, sync delta feed, `409` conflict prevention, and backup export -> restore into a second clean DB):

```bash
pnpm verify:clean
```

Validate Docker Compose syntax & production overlay configuration:

```bash
docker compose config -q
docker compose -f docker-compose.yml -f infrastructure/compose/docker-compose.prod.yml --profile proxy config -q
```
