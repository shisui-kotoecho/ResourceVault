# ResourceVault — Installation Guide

ResourceVault is **100% free, open-source (`AGPL-3.0-only`), and self-host-first**. It runs on a local machine, a personal server/VPS, or any public cloud container platform with zero paid dependencies.

> **Release Status (`v0.1.0-alpha.1` Preview):** Core web dashboard, PostgreSQL 17 search, multi-device sync, self-hosting Docker stack, official 14-tool MCP server, and Chromium/Firefox browser extension are ready for local and private self-hosted use. If exposing ResourceVault to the public internet prior to `v1.0.0`, place it behind a reverse proxy with rate limiting (see [`SECURITY.md`](../../SECURITY.md)).

---

## Choose Your Installation Path

| Path                                                                    | Best For                                       | Requirements                 |
| ----------------------------------------------------------------------- | ---------------------------------------------- | ---------------------------- |
| **[1. Docker Compose](#1-docker-compose-recommended-for-self-hosting)** | Personal server, home lab, VPS                 | Docker 24+ & Compose v2      |
| **[2. Local Development](#2-local-development-from-source)**            | Contributors, local evaluation                 | Node.js 22+, `pnpm` 10+      |
| **[3. Public Cloud Containers](#3-public-cloud-containers)**            | Fly.io, Railway, Render, ECS, Kubernetes       | Container host + PG 16/17    |
| **[4. MCP Server (AI Clients)](#4-mcp-server-setup)**                   | Claude Desktop, Cursor, VS Code, Windsurf      | Running ResourceVault + PAT  |
| **[5. Browser Extension](#5-browser-extension-chrome--firefox)**        | Saving pages & selections from any browser tab | Chromium 114+ / Firefox 112+ |

---

## 1. Docker Compose (Recommended for Self-Hosting)

```bash
# 1. Clone the repository
git clone https://github.com/OWNER/ResourceVault.git
cd ResourceVault

# 2. Create your environment file
cp .env.example .env

# 3. Generate a unique 64-hex-character AUTH_SECRET
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
# (Or with OpenSSL: openssl rand -hex 32)
```

Edit `.env` and replace the placeholder values:

- `AUTH_SECRET=<your-generated-64-char-secret>` _(production boot rejects `.env.example` placeholder secrets)_
- `POSTGRES_PASSWORD=<strong-random-password>`
- `APP_URL=http://localhost:3000` (or `https://vault.example.com` behind HTTPS)
- `NEXT_PUBLIC_APP_URL=http://localhost:3000` (must match `APP_URL`)

Start PostgreSQL 17 and ResourceVault Web:

```bash
docker compose up -d --build
```

On first boot, the container automatically verifies `/data/storage` writability, applies Drizzle SQL migrations (`0000` + `0001`), seeds all 17 built-in resource types, and starts the server at `http://localhost:3000`.

Verify readiness:

```bash
curl -s http://localhost:3000/api/health/ready
```

For production VPS hardening (internal PostgreSQL, log rotation, automatic Let's Encrypt HTTPS via Caddy, backups, and restore), continue to [`docs/deployment/SELF_HOSTING.md`](./SELF_HOSTING.md).

---

## 2. Local Development (From Source)

### Prerequisites

- **Node.js** `>= 22.0.0` (LTS)
- **pnpm** `>= 10.0.0` (repo pinned to `pnpm@12.23.0` via Corepack)
- **Docker** (optional — recommended for local PostgreSQL 17; if `DATABASE_URL` is unset in non-production mode, ResourceVault automatically falls back to embedded PostgreSQL 17 via PGlite!)

### Install & Run

```bash
git clone https://github.com/OWNER/ResourceVault.git
cd ResourceVault
pnpm install

# Copy example env (works out of the box with EMAIL_PROVIDER=console)
cp .env.example .env        # PowerShell: Copy-Item .env.example .env

# Option A: With local Docker PostgreSQL 17
pnpm docker:db
pnpm db:init                # Applies migrations + idempotent 17-type seed
pnpm dev:web

# Option B: Zero-Docker quick start (comment out DATABASE_URL in .env)
pnpm dev:web                # Uses embedded PostgreSQL 17 (PGlite) automatically
```

Open `http://localhost:3000`, click **Create an account**, and sign in immediately (zero SMTP required in local mode).

Verify a clean environment end-to-end (migrations, seed, storage, auth, sync, conflict detection, and backup/restore):

```bash
pnpm verify:clean
```

---

## 3. Public Cloud Containers

Deploy the root [`Dockerfile`](../../Dockerfile) to Fly.io, Railway, Render, ECS, or Kubernetes with:

- Managed or self-managed PostgreSQL 16/17 (`pg_trgm` enabled)
- Persistent volume mounted at `/data/storage` (`STORAGE_LOCAL_PATH=/data/storage`)
- Required environment variables: `NODE_ENV=production`, `DATABASE_URL`, `AUTH_SECRET`, `APP_URL`, `NEXT_PUBLIC_APP_URL`, `TRUST_PROXY=true`
- Readiness probe: `GET /api/health/ready`

See [`docs/deployment/SELF_HOSTING.md`](./SELF_HOSTING.md#public-cloud-container-platforms-flyio-railway-render-ecs-kubernetes) for multi-replica migration guidance.

---

## 4. MCP Server Setup

Build the standalone MCP CLI (`stdio` + `streamable-http`):

```bash
pnpm --filter @rv/mcp build
```

Or run the optional Docker MCP container (`--profile mcp`):

```bash
docker compose --profile mcp up -d --build
```

Mint a scoped Personal Access Token (`rv_live_...`) and connect Claude Desktop, Cursor, VS Code, Windsurf, or any Streamable HTTP client using [`docs/mcp/MCP_GUIDE.md`](../mcp/MCP_GUIDE.md).

---

## 5. Browser Extension (Chrome & Firefox)

Build both Manifest V3 bundles (~97 KB total each, zero third-party runtime dependencies):

```bash
pnpm build:extension
# Outputs:
#   apps/extension/dist/chrome/   (Chrome, Edge, Brave, Arc)
#   apps/extension/dist/firefox/  (Firefox 112+)
```

Then open `${APP_URL}/extension/connect` while signed in to generate a zero-password scoped extension token (`rv_live_...`) and follow [`docs/extension/EXTENSION_GUIDE.md`](../extension/EXTENSION_GUIDE.md) to load the unpacked bundle in Chromium or Firefox.
