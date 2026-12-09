# ResourceVault — Live Docker Verification & Investigation Report

**Date:** 2026-12-06  
**Host Engine:** Docker Desktop `29.9.3` (`linux/x86_64`)  
**Compose File:** [`docker-compose.yml`](../docker-compose.yml) (Project name: `resourcevault`)

---

## 1. Investigation Summary: Why Docker Desktop Initially Showed 4 Images and 0 Containers

The ResourceVault containers did **not** crash or exit unexpectedly.

1. **Initial Baseline Verification Drill (Earlier in Session):**
   - Built `resourcevault-web:latest` and `resourcevault-mcp:latest`, pulled `postgres:17-alpine`, and pulled `alpine:3.21` (used by `infrastructure/scripts/backup.ps1` and `restore.ps1` to archive/extract the storage volume).
   - Verified all 12 live Docker checks (PostgreSQL 17 boot, Drizzle auto-migrations + 17-type seed, `/api/health`, `/api/health/ready`, MCP `/health`, user registration/auth, CRUD/FTS/`409` optimistic lock, UID-1001 `/data/storage` persistence, MCP Streamable HTTP `401`/`403`/14 tools, SHA-256 backup & safe-test-DB restore, and full `down` -> `up -d` restart persistence).
   - At the end of that isolated verification drill, the test cleanup step **intentionally executed `docker compose --env-file <scratch-env> --profile mcp down -v`** so temporary verification credentials and test records would not be left behind.
   - Because `docker compose down -v` removes containers, networks, and named volumes while keeping locally built/pulled images cached, Docker Desktop showed the 4 cached images (`postgres:17-alpine`, `resourcevault-mcp:latest`, `resourcevault-web:latest`, `alpine:3.21`) and **0 containers**.

2. **Pre-Restart Diagnostic Snapshot (Before Re-Starting):**
   - `docker ps -a`: 0 containers (zero crashed/exited containers, zero non-zero exit codes).
   - `docker compose --profile mcp ps -a`: 0 services.
   - `docker compose ls -a`: 0 active Compose projects.
   - `docker volume ls`: 0 volumes (temporary verification volumes were removed during the earlier test cleanup; no pre-existing user data existed).
   - `.env` in workspace root: absent (`Test-Path .env` -> `False`).

---

## 2. Restart Verification Using the Documented Self-Hosting Flow

To verify that ResourceVault starts cleanly via the documented self-hosting command and stays running in Docker Desktop without deleting or resetting anything:

1. Created the local gitignored `.env` from `.env.example` with locally generated cryptographically random `AUTH_SECRET` (64 hex chars) and `POSTGRES_PASSWORD` (48 hex chars) — never printed to logs, terminal, or documentation.
2. Executed the documented Compose command:
   ```powershell
   docker compose --profile mcp up -d --build
   ```
   This rebuilt `resourcevault-web:latest` (including all Phase 5B + `v1.0.0` hardening routes: `/settings`, `/forgot-password`, `/reset-password`, `/verify-email`, `/api/v1/settings`, `/api/v1/workspaces/[wsId]/attachments/*`, `/metadata/fetch`, `/audit-logs`, `/members`, zero-Redis rate limiting, strict CSP, `rehype-sanitize`, and i18n) and `resourcevault-mcp:latest`.

### 2.1 Live Container & Compose State (`docker compose --profile mcp ps -a`)

| Container Name           | Service    | Image                | Status    | Health    | ExitCode | Restarts | Published Ports            |
| ------------------------ | ---------- | -------------------- | --------- | --------- | -------- | -------- | -------------------------- |
| `resourcevault-postgres` | `postgres` | `postgres:17-alpine` | `running` | `healthy` | `0`      | `0`      | `127.0.0.1:5432->5432/tcp` |
| `resourcevault-web`      | `web`      | `resourcevault-web`  | `running` | `healthy` | `0`      | `0`      | `0.0.0.0:3000->3000/tcp`   |
| `resourcevault-mcp`      | `mcp`      | `resourcevault-mcp`  | `running` | `healthy` | `0`      | `0`      | `127.0.0.1:3100->3100/tcp` |

- **Compose Project:** `resourcevault` — `running(3)` (`E:\Software\Projects\ResourceVault\docker-compose.yml`).
- **Docker Compose Profiles Used:** Default (`postgres`, `web`) + `--profile mcp` (`mcp`). (Optional `--profile dev-mail` starts Mailpit; optional prod overlay `--profile proxy` starts Caddy TLS.)

### 2.2 Named Volumes Verified (`docker volume ls`)

| Driver  | Volume Name             | Purpose                                                                                   |
| ------- | ----------------------- | ----------------------------------------------------------------------------------------- |
| `local` | `resourcevault_pgdata`  | Persistent PostgreSQL 17 database storage                                                 |
| `local` | `resourcevault_storage` | Persistent local file/attachment storage mounted at `/data/storage` (UID `1001` `nextjs`) |

### 2.3 Startup Logs Verified

- **`resourcevault-web`:**
  - Verified `/data/storage` writability, applied Drizzle migrations (`0000` + `0001`), idempotently seeded all 17 built-in resource types, and started Next.js `16.5.0` standalone on `0.0.0.0:3000`.
- **`resourcevault-mcp`:**
  - Started `resourcevault-mcp v0.1.0` listening on `http://0.0.0.0:3100/mcp` (health: `/health`) forwarding authenticated API calls strictly to `http://web:3000`.

### 2.4 Live Health & Security Header Verification

| Endpoint                                     | HTTP Status | Observed Response / Headers                                                    |
| -------------------------------------------- | ----------- | ------------------------------------------------------------------------------ |
| `GET http://localhost:3000/api/health`       | `200 OK`    | `status: "ok"`, `database: "connected"` (`2ms`), `storage: "ok"` (`local`)     |
| `GET http://localhost:3000/api/health/ready` | `200 OK`    | `status: "ok"`, `database: "connected"` (`1ms`), `storage: "ok"` (`local`)     |
| `GET http://127.0.0.1:3100/health`           | `200 OK`    | `status: "ok"`, `service: "resourcevault-mcp"`, `transport: "streamable-http"` |
| `GET http://localhost:3000/sign-in`          | `200 OK`    | `Content-Security-Policy` present (`true`), `X-Frame-Options: DENY`            |

**Current State:** All 3 containers (`resourcevault-postgres`, `resourcevault-web`, `resourcevault-mcp`) and both persistent volumes (`resourcevault_pgdata`, `resourcevault_storage`) have been **left running and intact**.

---

## 3. Exact PowerShell Commands for Daily Self-Hosted Operation

Run all commands from the repository root (`e:\Software\Projects\ResourceVault`):

```powershell
# Start PostgreSQL + Web + MCP (preserves existing volumes and database data)
docker compose --profile mcp up -d

# Start PostgreSQL + Web only (without MCP container)
docker compose up -d

# Rebuild and start after pulling code updates (preserves existing volumes and data)
docker compose --profile mcp up -d --build

# Check container status and health
docker compose --profile mcp ps -a

# View live logs
docker compose --profile mcp logs -f web mcp

# Stop containers cleanly WITHOUT deleting data or volumes
docker compose --profile mcp stop

# Or stop and remove containers/network WITHOUT deleting named volumes (NEVER pass -v unless you intend to wipe all data!)
docker compose --profile mcp down

# Verify health endpoints from PowerShell
Invoke-RestMethod http://localhost:3000/api/health/ready | ConvertTo-Json -Depth 4
Invoke-RestMethod http://127.0.0.1:3100/health | ConvertTo-Json -Depth 4

# Create a verified SHA-256 backup of PostgreSQL + storage volume
.\infrastructure\scripts\backup.ps1 -BackupRoot .\backups
```

> **Data Safety Warning:** Never run `docker compose down -v` on an instance containing data you want to keep—the `-v` flag deletes `resourcevault_pgdata` and `resourcevault_storage`. Use `docker compose --profile mcp stop` or `docker compose --profile mcp down` (without `-v`).
