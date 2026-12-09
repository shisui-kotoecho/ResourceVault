# ResourceVault

**ResourceVault** is a free, open-source (`AGPL-3.0-only`), self-host-first resource management platform for saving, organizing, searching, managing, and synchronizing bookmarks, articles, videos, courses, documentation, GitHub repositories, tools, PDFs, files, notes, ideas, jobs, opportunities, and custom resources.

> **Release Status — `v0.1.0-alpha.1` (First Public Open-Source Preview):**  
> Core Web Dashboard, PostgreSQL 17 FTS/trigram search, multi-workspace RBAC & scoped PATs, server-authoritative multi-device sync, self-hosting Docker stack with verified backup/restore, official 14-tool MCP server (`stdio` + `streamable-http`), and Chromium/Firefox Manifest V3 browser extension are complete and tested.  
> **Not yet `v1.0.0` production-ready for untrusted public multi-tenant exposure** without reverse-proxy rate limiting; see [`CHANGELOG.md`](./CHANGELOG.md) and [`docs/PROJECT_STATUS.md`](./docs/PROJECT_STATUS.md) for incomplete features and `v1.0.0` milestones.

---

## Core Principles

- **Zero-Cost & Self-Host First**: 100% free and open-source stack (`Next.js`, `PostgreSQL 17`, `Drizzle ORM`, `Better Auth`, local filesystem storage, local console/SMTP email, self-hosted fonts). Zero paid APIs, AI keys, managed DBs, or SaaS dependencies required. Verified automatically via `pnpm audit:licenses`.
- **Modular Monolith**: Clear, ESLint-enforced boundaries between Web UI, REST API (`/api/v1/*`), Application Services (`@rv/api`), Auth (`@rv/auth`), Database (`@rv/database`), Storage (`@rv/storage`), MCP (`@rv/mcp-core`, `apps/mcp`), and Browser Extension (`apps/extension`).
- **Strict Visual Fidelity**: Dark inset dashboard reproduces [`docs/design/reference-dashboard.png`](./docs/design/reference-dashboard.png) per [`docs/design/DESIGN_SPEC.md`](./docs/design/DESIGN_SPEC.md).

---

## Key Capabilities (`v0.1.0-alpha.1`)

- **Dark Reference-Faithful Web Dashboard**: Grid & List views, 4-column stat cards, collapsible sidebar, 17 built-in resource types, collections, 7-tone tags with inline creation, Favorites, Archive, Trash with undo, **multi-select checkboxes, page-scoped Select All (with explicit paginated "Select all X matching resources" opt-in), contextual Bulk Action Toolbar, and confirmed Bulk Delete (soft delete to Trash + permanent purge in Trash)**, Import/Export (Netscape HTML, lossless JSON v1, OWASP-neutralized CSV, Markdown `.md`, and complete Obsidian vaults via folder or `.zip` with attachments & internal wikilinks), and responsive desktop/tablet/mobile layouts.
- **Self-Hosted User Profile, Username & Avatar Management**: Dedicated `/profile` experience and Settings Profile tab with display name editing, optional case-insensitive unique username (`3–30` chars), verified email change (Better Auth), 12 zero-API self-hosted built-in avatars, and private local avatar upload/replacement/deletion with 3-layer magic-byte validation (`JPEG`/`PNG`/`WebP`, 2 MiB default cap), replaced-file disk cleanup, and owner-only sandboxed streaming (`default-src 'none'; sandbox`).
- **Native PostgreSQL 17 Search**: Weighted `tsvector` full-text search + `pg_trgm` trigram similarity with combinable filters, sorting, and cursor pagination — zero external search engine required.
- **Multi-User & Multi-Workspace Security**: Better Auth supporting unified **Email or Username** login (`POST /api/auth/sign-in/identifier` with anti-enumeration generic `401`, case normalization, rate limiting, and zero-SMTP `ConsoleEmailProvider` default + `SmtpEmailProvider`), Personal & Team Workspaces, 4-role RBAC (`owner`, `admin`, `editor`, `viewer`), SHA-256 hashed workspace-pinned PATs (`rv_live_...`), same-origin CSRF protection, cross-workspace PostgreSQL triggers, and append-only `audit_logs`.
- **Multi-Device Synchronization**: Server-authoritative `/api/v1/workspaces/:wsId/sync/{state,changes}` delta sync, SSR cursor anchoring, exponential-backoff offline recovery, and non-destructive `409 VERSION_CONFLICT` resolution (never silently overwrites concurrent edits).
- **Official MCP Server**: `@modelcontextprotocol/sdk` adapter exposing 14 validated tools strictly over `/api/v1/*` (`stdio` CLI + hardened `streamable-http` with upstream PAT preflight `401`, `Origin` DNS-rebinding `403`, destructive confirmation + MCP `elicitation`, and `audit_logs` tagged `actor_type='mcp'`).
- **Cross-Browser MV3 Extension**: Lightweight (~95 KiB / 97 KB total, zero third-party runtime deps) TypeScript extension for Chromium (`dist/chrome`) and Firefox (`dist/firefox`) with zero password storage, `/extension/connect` token minting, Save Page & Save Selected Text, duplicate-URL detection, collections, inline tags, favorites, and delta sync.

---

## Quick Start

### Self-Hosted Docker Compose

```bash
git clone https://github.com/OWNER/ResourceVault.git
cd ResourceVault
cp .env.example .env
# Generate a strong AUTH_SECRET (64 hex chars) and update .env:
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

docker compose up -d --build
# Production overlay (internal PostgreSQL, log rotation, optional Caddy HTTPS with --profile proxy):
docker compose -f docker-compose.yml -f infrastructure/compose/docker-compose.prod.yml --profile proxy up -d --build
# Optional MCP Streamable HTTP container:
docker compose --profile mcp up -d --build
```

### Local Development

```bash
pnpm install
cp .env.example .env        # PowerShell: Copy-Item .env.example .env
pnpm docker:db              # Optional: unset DATABASE_URL to use embedded PostgreSQL 17 (PGlite)
pnpm db:init                # Applies Drizzle migrations + idempotent 17-type seed
pnpm dev:web                # Starts Next.js at http://localhost:3000
```

### Verification & Build Commands

```bash
pnpm format:check           # Prettier check
pnpm audit:licenses         # Automated AGPL-3.0 SPDX dependency license audit
pnpm lint                   # ESLint + architectural import-boundary rules
pnpm typecheck              # Strict TypeScript checks across root + all 12 packages
pnpm test                   # Vitest unit & PostgreSQL 17 integration suites
pnpm verify:clean           # Clean-env migration, storage, auth, sync, conflict & backup/restore check
pnpm build                  # Build all 12 packages (Web, MCP CLI, Chrome & Firefox extensions)
pnpm build:extension        # Build apps/extension/dist/{chrome,firefox}
pnpm test:e2e               # Playwright Chromium E2E suite (install Chromium once via playwright install)
```

---

## Repository Structure

```text
apps/
  web/              # Next.js 16 App Router dashboard, /extension/connect & /api/* handlers
  mcp/              # Official MCP CLI (stdio) & Streamable HTTP server (HTTP-only boundary)
  extension/        # Cross-browser Manifest V3 extension (Chromium + Firefox; HTTP-only boundary)

packages/
  types/            # Shared TypeScript DTOs, enums, permission scopes, envelopes
  config/           # Shared tsconfig bases & Zod environment validation
  validation/       # Shared Zod v4 validation schemas (strict URL/input rules)
  database/         # PostgreSQL 17 pool, Drizzle ORM schema, migrations, seed & db-init
  storage/          # StorageProvider abstraction & LocalStorageProvider
  auth/             # Better Auth, Console/SMTP EmailProvider, RBAC & SHA-256 PATs
  api/              # Modular application services (Resources, Collections, Tags, Search, Sync, Import/Export, Tokens)
  ui/               # Dark design tokens, Tailwind v4 & shadcn/ui primitives
  mcp-core/         # Typed HTTP API client, 14 MCP tools & confirmation guards (zero DB access)

infrastructure/     # Dockerfiles, prod Compose overlay, Caddyfile, backup/restore & license audit scripts
tests/
  integration/      # Vitest PostgreSQL 17, API, sync, MCP, extension & boundary suites
  e2e/              # Playwright end-to-end browser & visual regression tests
docs/               # Specifications, architecture, deployment, development, MCP & extension guides
```

---

## Documentation

| Document                                                                               | Purpose                                                                              |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| [`docs/deployment/INSTALLATION.md`](./docs/deployment/INSTALLATION.md)                 | Step-by-step installation for Docker, local dev, cloud, MCP & browser extension      |
| [`docs/deployment/SELF_HOSTING.md`](./docs/deployment/SELF_HOSTING.md)                 | Production VPS hardening, Caddy HTTPS, migrations, backup/restore & clean verify     |
| [`docs/development/DEVELOPMENT.md`](./docs/development/DEVELOPMENT.md)                 | Monorepo workflow, boundaries, testing strategy & contributor commands               |
| [`docs/development/database-and-auth.md`](./docs/development/database-and-auth.md)     | PostgreSQL 17 schema, FTS triggers, Better Auth, RBAC & email providers              |
| [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md)                                       | Modular monolith design, boundaries, schema, sync, security & release strategy       |
| [`docs/guides/MARKDOWN_OBSIDIAN_IMPORT.md`](./docs/guides/MARKDOWN_OBSIDIAN_IMPORT.md) | Single `.md`, multi-file & Obsidian vault import guide, syntax, attachments & limits |
| [`docs/mcp/MCP_GUIDE.md`](./docs/mcp/MCP_GUIDE.md)                                     | Official MCP server setup (Claude Desktop, Cursor, VS Code, Windsurf, HTTP)          |
| [`docs/extension/EXTENSION_GUIDE.md`](./docs/extension/EXTENSION_GUIDE.md)             | Chromium & Firefox MV3 extension build, installation, PAT connect & usage guide      |
| [`docs/PRODUCT_SPEC.md`](./docs/PRODUCT_SPEC.md)                                       | Product vision, zero-cost policy, personas, user stories & 17+ resource types        |
| [`docs/design/DESIGN_SPEC.md`](./docs/design/DESIGN_SPEC.md)                           | Pixel-faithful dark UI specification sampled from `reference-dashboard.png`          |
| [`docs/ROADMAP.md`](./docs/ROADMAP.md)                                                 | Phased execution roadmap (Phases 0–8) & Semantic Versioning release strategy         |
| [`docs/TECH_DECISIONS.md`](./docs/TECH_DECISIONS.md)                                   | Architecture Decision Records (ADRs 001–009) & Risk Register                         |
| [`docs/ACCEPTANCE_CRITERIA.md`](./docs/ACCEPTANCE_CRITERIA.md)                         | Cross-cutting & per-phase verification gates                                         |
| [`docs/PROJECT_STATUS.md`](./docs/PROJECT_STATUS.md)                                   | Live implementation status, verified gates & known pre-1.0 limitations               |
| [`CHANGELOG.md`](./CHANGELOG.md)                                                       | Versioned release history & known limitations                                        |
| [`CONTRIBUTING.md`](./CONTRIBUTING.md)                                                 | Contribution guidelines, zero-cost policy & pre-PR verification                      |
| [`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md)                                           | Contributor Covenant v2.1 community standards                                        |
| [`SECURITY.md`](./SECURITY.md)                                                         | Vulnerability reporting, supported versions & security architecture                  |

---

## License

Licensed under the **GNU Affero General Public License v3.0 (`AGPL-3.0-only`)**. See [`LICENSE`](./LICENSE) for the complete verbatim license text.
