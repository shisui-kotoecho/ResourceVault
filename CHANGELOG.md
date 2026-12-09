# Changelog

All notable changes to **ResourceVault** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [Unreleased]

### Added (`Phase 5B + v1.0.0 Hardening`)

- **Built-In Zero-Redis Sliding-Window Rate Limiting**: Pluggable `RateLimiter` (`InMemorySlidingWindowRateLimiter` with bounded key eviction) enforced across `/api/auth/*`, all `/api/v1/*` routes (`apiRead`, `apiWrite`, `upload`, `metadataFetch`, `importExport`), and `apps/mcp` Streamable HTTP with standard `429` + `Retry-After` responses.
- **Application-Wide Strict Content-Security-Policy**: Added strict app-wide `Content-Security-Policy`, `Cross-Origin-Opener-Policy: same-origin`, and `X-Permitted-Cross-Domain-Policies: none` in `apps/web/next.config.ts` while preserving sandboxed `default-src 'none'; sandbox` CSP on exports and attachment downloads.
- **Secure Attachment Upload/Download with Magic-Byte Validation**: Pure-TypeScript magic-byte inspector (`inspectFileMagicBytes` blocking spoofed HTML/SVG/PE/ELF/Mach-O/shebang payloads), `AttachmentService`, `/api/v1/workspaces/:wsId/resources/:id/attachments`, `/attachments/:attachmentId`, `/attachments/:attachmentId/download` (sandboxed headers), and Resource Detail drawer upload/download/delete UI.
- **SSRF-Protected Direct URL Metadata Fetcher**: DNS-pinned `MetadataService` blocking IPv4/IPv6 loopback, RFC1918, cloud metadata (`169.254.169.254`), ULA, link-local, NAT64, IPv4-mapped private IPs, and redirect hops (max 3), wired to `POST /api/v1/workspaces/:wsId/metadata/fetch` and the Add/Edit modal "Fetch info" button.
- **Authentication Sub-Pages**: Added dark-themed `/forgot-password`, `/reset-password`, and `/verify-email` pages plus "Forgot password?" link on `/sign-in`.
- **Settings & Audit Log UI**: Added `UserSettingsService`, `AuditLogService`, `/api/v1/settings`, `/api/v1/workspaces/:wsId/audit-logs` (Owner/Admin only), `/api/v1/workspaces/:wsId/members`, and `/settings` UI (Preferences & Language, Scoped PAT manager, Workspace Members, and searchable Audit Log viewer).
- **Safe Markdown Rendering (`rehype-sanitize`)**: Wired `react-markdown` + `remark-gfm` + strict `rehype-sanitize` into Resource Detail notes with automated XSS regression tests.
- **Externalized Internationalization (i18n)**: Added typed message catalogs (`en`, `es`, `de`, `fr`, `bn`) with `I18nProvider` / `useI18n` persisted via user preferences.
- **Live Docker Compose Verification Fix**: Fixed `.dockerignore` to exclude nested `**/node_modules`, `**/.next`, `**/.turbo`, and `**/dist`; verified full live Compose stack (PG 17 + Web + MCP), SHA-256 backup/restore into isolated test DB/volume, and container restart persistence.

---

## [0.1.0-alpha.1] - 2026-12-06

First public open-source preview release (`AGPL-3.0-only`, zero-cost, self-host-first).

### Added

- **Monorepo & Modular Architecture**: `pnpm` workspaces + Turborepo with 12 packages (`@rv/types`, `@rv/config`, `@rv/validation`, `@rv/database`, `@rv/storage`, `@rv/auth`, `@rv/api`, `@rv/ui`, `@rv/mcp-core`, `@rv/mcp`, `@rv/extension`, `@rv/web`) and strict ESLint-enforced architectural boundaries.
- **PostgreSQL 17 Database & Search (`@rv/database`, `@rv/api`)**:
  - 18 normalized Drizzle ORM tables with RFC 9562 UUIDv7 primary keys, forward-only SQL migrations (`0000` + `0001`), idempotent 17-type built-in seed, weighted native PostgreSQL Full-Text Search (`tsvector`) + `pg_trgm` trigram similarity, and 4 cross-workspace isolation triggers.
  - Non-production embedded PostgreSQL 17 (`@electric-sql/pglite`) fallback for zero-Docker local development and testing.
- **Authentication, Multi-Workspace RBAC & Scoped PATs (`@rv/auth`)**:
  - Better Auth email/password authentication with verification & password reset flows, zero-SMTP `ConsoleEmailProvider` default + `SmtpEmailProvider` (`nodemailer`).
  - Automatic Personal Workspace provisioning on signup, 4-role RBAC (`owner`, `admin`, `editor`, `viewer`), SHA-256 hashed workspace-pinned Personal Access Tokens (`rv_live_...`), runtime `Role ∩ TokenScopes` intersection, and append-only `audit_logs`.
- **Versioned REST API (`/api/v1/*`)**:
  - 20 `Cache-Control: no-store` endpoints covering identity (`/me`), workspaces, resources (CRUD, favorite, archive, trash, restore, permanent delete, empty trash), collections, tags, resource types, stats, import/export (Netscape HTML, lossless JSON v1, OWASP-neutralized CSV), delta sync (`/sync/state`, `/sync/changes`), and session-only PAT management (`/tokens`).
  - Optimistic concurrency (`expectedVersion` -> `409 VERSION_CONFLICT` with `currentEntity`) and same-origin session CSRF protection.
- **Dark Reference-Faithful Web Dashboard (`apps/web`, `@rv/ui`)**:
  - Pixel-faithful dark inset dashboard (`#171717` / `#0A0A0A` / `#212121` / `#141414` / `#F42C37` / `#FAFAFA`), responsive desktop/tablet/mobile layouts, Grid & List views, debounced PostgreSQL FTS, sorting/filtering, inline tag creation, Import/Export wizard, Workspace Switcher, and dark `/sign-in` + `/sign-up` pages.
- **Server-Authoritative Multi-Device Synchronization**:
  - SSR-anchored sync cursor, 4s visibility-aware delta polling with focus/visibility/`online` catch-up, capped exponential backoff (`2s -> 30s`), non-intrusive offline recovery banner preserving loaded cards, and non-destructive `409 VERSION_CONFLICT` resolution modal (`Reload latest version` / `Keep my changes`).
- **Self-Hosting & Disaster Recovery**:
  - Hardened non-root multi-stage `Dockerfile` (`nextjs:1001`) with standalone bundled `db-init.mjs` auto-migrations, `docker-compose.yml` + `infrastructure/compose/docker-compose.prod.yml` (internal PostgreSQL 17, persistent `rv_pgdata` & `rv_storage` volumes, optional Caddy HTTPS `--profile proxy`, optional Mailpit `--profile dev-mail`), `LocalStorageProvider` with path-traversal guards + `/api/health/ready` DB & storage probes, cross-platform `backup.{sh,ps1}` / `restore.{sh,ps1}` with SHA-256 manifests, and `pnpm verify:clean`.
- **Official MCP Server (`@rv/mcp-core`, `apps/mcp`)**:
  - Built on `@modelcontextprotocol/sdk` (`1.32.2`) over an HTTP-only `/api/v1/*` boundary (zero DB imports) exposing 14 validated tools with MCP annotations, destructive confirmation + MCP `elicitation` guards, `stdio` CLI (`apps/mcp/dist/cli.mjs`), hardened `streamable-http` server (upstream PAT preflight `401`, `Origin` DNS-rebinding `403`, 1 MiB bounded JSON body `413`), `Dockerfile.mcp`, optional Compose `--profile mcp`, and client setup guide (`docs/mcp/MCP_GUIDE.md`).
- **Cross-Browser MV3 Extension (`apps/extension`)**:
  - Lightweight TypeScript Manifest V3 extension targeting Chromium (`dist/chrome`, ~95 KiB / 97 KB total) and Firefox (`dist/firefox`, ~95 KiB / 97 KB total) with zero third-party runtime dependencies, zero password storage (`storage.local`-only PATs), dynamic portless `optional_host_permissions`, `/extension/connect` web token generator, Save Page & Save Selected Text (popup, context menus, `Alt+Shift+N`), duplicate-URL detection with `409` editing, collections, inline tags, favorites, and delta sync (`docs/extension/EXTENSION_GUIDE.md`).
- **Open-Source Governance & Automated Quality Gates**:
  - Verbatim `AGPL-3.0-only` `LICENSE`, `audit:licenses` automated SPDX dependency license auditor, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, GitHub issue/PR templates, CI workflow, and tagged release workflow.

### Known Limitations (`v0.1.0-alpha.1` Preview)

- **Pre-1.0 / Not yet hardened for untrusted public multi-tenant internet exposure** without an upstream reverse-proxy rate limiter (built-in HTTP rate limiting and app-wide strict CSP are scheduled before `v1.0.0`).
- File attachment upload/download routes & UI, SSRF-protected URL metadata auto-fetch (plus runtime wiring for `LOG_LEVEL`, `METADATA_FETCH_*`, and `UPLOAD_MAX_THUMBNAIL_BYTES`), dedicated auth sub-pages (`/verify-email`, `/forgot-password`, `/reset-password`), bulk resource actions, workspace member/invitation/custom-type/audit-log REST endpoints & Settings UI, rich Markdown preview (`rehype-sanitize`), and i18n message catalogs are not yet implemented.
- Live Docker image builds (`Dockerfile` / `Dockerfile.mcp`) are verified via CI on Linux runners; local release validation on Windows verified Compose manifests, standalone Next.js output, standalone `db-init.mjs`, and standalone `apps/mcp/dist/cli.mjs` without a running local Docker daemon.
