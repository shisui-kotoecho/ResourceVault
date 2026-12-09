# ResourceVault — Production & Integration Readiness Report

**Report Date:** 2026-12-06  
**Audited Baseline:** `v0.1.0-alpha.1` Preview (`AGPL-3.0-only`, 12-package monorepo)  
**Companion Document:** [`docs/INTEGRATION_READINESS.md`](./INTEGRATION_READINESS.md)

---

## Executive Readiness Summary (Updated Post-Docker & Phase 5B Hardening)

- **Live Docker Compose Baseline:** **VERIFIED PASS (12/12 checks)** — built `resourcevault-web` & `resourcevault-mcp`, booted PostgreSQL 17 + Web + MCP (`healthy`), verified auto-migrations, auth, CRUD/search, UID-1001 storage, live MCP Streamable HTTP, SHA-256 `backup.ps1` + `restore.ps1` into an isolated test DB/volume, and container restart persistence.
- **Phase 5B + `v1.0.0` Security & Feature Hardening:** **COMPLETE** — built-in zero-Redis rate limiting, app-wide strict CSP, magic-byte attachment upload/download, DNS-pinned SSRF metadata fetcher, `/forgot-password`/`/reset-password`/`/verify-email` pages, `/settings` + Audit Log UI, `rehype-sanitize` Markdown rendering, and externalized i18n (`en`/`es`/`de`/`fr`/`bn`).
- **Automated Verification Baseline:** `457/457` AGPL-3.0 license audit, `12/12` typecheck & build, `0` lint/format errors, **22/22 Vitest files (130/130 tests)**, `verify:clean`, and **10/10 Playwright Chromium E2E tests** passing.
- **Remaining Before Public Tag:** Replace `OWNER` placeholders once GitHub username/repo are provided and verify first GitHub Actions CI run (`ci.yml`).

---

## Infrastructure & Capability Verification Matrix (Step 8)

Safe, non-destructive verification checks executed against the current workspace (without altering production data or overwriting configuration):

| #   | Capability                          | Status                    | Verification Evidence & Honest Notes                                                                                                                                                                                                                                                                                                                                                             |
| --- | ----------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | **Install dependencies**            | **PASS**                  | `pnpm-lock.yaml` intact across all 12 workspace packages; `pnpm audit:licenses` verified 358/358 installed packages are AGPL-3.0-compatible.                                                                                                                                                                                                                                                     |
| 2   | **Start PostgreSQL**                | **PARTIAL**               | Embedded PostgreSQL 17 (`@electric-sql/pglite`) starts and passes all integration/E2E/clean-install tests automatically. **Local Docker PostgreSQL 17 (`127.0.0.1:5432`) is not running** because Docker Desktop's Linux engine is stopped on this host.                                                                                                                                         |
| 3   | **Run database migrations**         | **PASS**                  | `0000_initial_schema.sql` + `0001_search_and_triggers.sql` + 17-type seed verified via `pnpm verify:clean`, `database-schema.test.ts`, and standalone `packages/database/dist/db-init.mjs` (`453 KB`, `node --check` clean).                                                                                                                                                                     |
| 4   | **Start the web application**       | **PASS**                  | Next.js 16.5 production build (`apps/web/.next/standalone/apps/web/server.js`, 29 routes) built cleanly and booted live during Playwright E2E (`10/10` tests passing).                                                                                                                                                                                                                           |
| 5   | **Register and authenticate users** | **PASS**                  | Better Auth email/password signup, Personal Workspace auto-provisioning, sign-in, sign-out, session isolation, and PAT verification pass in `auth-and-authorization.test.ts`, `verify:clean`, and Playwright E2E. _(Email verification & password reset work at backend/email-provider level; dedicated `/verify-email`, `/forgot-password`, `/reset-password` web UI pages are not built yet.)_ |
| 6   | **Create resources**                | **PASS**                  | Full CRUD, 17 built-in types, collections, inline tags, favorites, archive, trash, restore, permanent delete, empty trash, import/export, and `409 VERSION_CONFLICT` pass in Vitest & Playwright E2E.                                                                                                                                                                                            |
| 7   | **Upload local files**              | **PARTIAL**               | `LocalStorageProvider` (`put`/`get`/`delete`/`exists`, streamed byte caps, canonical path-traversal rejection, `checkHealth()`) passes unit tests & `verify:clean`. **HTTP file upload/download routes (`/api/v1/workspaces/:wsId/attachments`), magic-byte validation, and upload UI are NOT implemented yet.**                                                                                 |
| 8   | **Search resources**                | **PASS**                  | Weighted PostgreSQL FTS (`tsvector`) + `pg_trgm` trigram search, filters, sorting, and cursor pagination pass in `core-features.test.ts` and Playwright E2E.                                                                                                                                                                                                                                     |
| 9   | **Start the MCP server**            | **PASS**                  | `node apps/mcp/dist/cli.mjs --version` returned `resourcevault-mcp 0.1.0`; `stdio` & `streamable-http` transports with all 14 tools, PAT auth, RBAC/scope checks, confirmation guards, and `audit_logs` pass in `mcp-core.test.ts` and `mcp-server.test.ts`.                                                                                                                                     |
| 10  | **Run automated tests**             | **PASS**                  | `pnpm test`: **16/16 test files, 114/114 tests** passing; `pnpm test:e2e`: **10/10 Playwright Chromium tests** passing; `pnpm verify:clean`: passing; `pnpm lint` / `typecheck` / `format:check` / `build`: all passing.                                                                                                                                                                         |
| 11  | **Build Docker images**             | **UNTESTED LOCALLY**      | `Dockerfile` and `infrastructure/docker/Dockerfile.mcp` audited (all 12 `package.json` importers included) and wired into `.github/workflows/ci.yml` (`docker-smoke`). **Live `docker build` could not run locally because Docker Desktop Linux daemon is stopped.**                                                                                                                             |
| 12  | **Start using Docker Compose**      | **PARTIAL (CONFIG ONLY)** | All 3 Compose configs (`docker compose config -q`, `--profile mcp`, prod overlay `--profile mcp --profile proxy`) pass validation. **Live `docker compose up -d` could not run locally because Docker Desktop Linux daemon is stopped.**                                                                                                                                                         |
| 13  | **Backup the database**             | **PARTIAL**               | Logical JSON backup export verified in `pnpm verify:clean`. `infrastructure/scripts/backup.{sh,ps1}` audited (SHA-256 checksums for DB dump + storage tarball), **not executed live against Docker volumes locally** due to stopped Docker daemon.                                                                                                                                               |
| 14  | **Restore a backup**                | **PARTIAL**               | Logical JSON restore into a clean second PostgreSQL 17 database verified in `pnpm verify:clean`. `infrastructure/scripts/restore.{sh,ps1}` audited, **not executed live against Docker volumes locally** due to stopped Docker daemon.                                                                                                                                                           |

---

## Readiness Dashboard (13 Required Sections)

### 1. Project Implementation Status

Measured directly against the **58 explicit acceptance criteria** in [`docs/ACCEPTANCE_CRITERIA.md`](./ACCEPTANCE_CRITERIA.md) (Global 1.1–1.4 + Phases 1–8):

| Measurement Category                                        | Count       | Percentage of 58 Criteria | Scope Covered                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------------------------------------------- | ----------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Fully Implemented & Verified**                            | **43 / 58** | **74.1%**                 | Zero-cost policy (4/4), architectural boundaries (3/3), core auth/RBAC/PAT/IDOR/URL/audit security (5/9), Phase 1 monorepo & OSS docs (4/5), Phase 2 DB/auth/RBAC (4/5), Phase 3 core CRUD/search/sync/import-export API (5/7), Phase 4 reference dashboard UI (5/6), Phase 5A multi-device sync & conflict UX (2/4), Phase 6 MCP server (6/6), Phase 8 Chrome/Firefox MV3 extension (2/2), DoD for completed phases (3/3). |
| **Partially Implemented or Awaiting Live Docker/CI Runner** | **10 / 58** | **17.2%**                 | Local Docker Compose PG/Web boot (#51, #99), Docker volume `backup.sh`/`restore.sh` drill (#100), first GitHub Actions CI run (#102), `LocalStorageProvider` magic-byte check & HTTP upload/serving route (#31, #58), bulk resource operations (#64), SSRF/rate-limit security tests (#70), Add/Edit modal metadata/attachment UI (#77), Team Workspace invitation UI (#85).                                                |
| **Not Yet Implemented**                                     | **5 / 58**  | **8.6%**                  | `rehype-sanitize` Markdown rendering (#30), SSRF-hardened URL metadata fetcher (#32), built-in zero-Redis rate limiter (#33), User/Workspace Settings & Audit Log viewer UI (#86), externalized i18n message catalog (#101).                                                                                                                                                                                                |

**Missing Canonical Document Noted:** `docs/SESSION_HANDOFF.md` (referenced in audit checklist) does not exist; live status is maintained in `docs/PROJECT_STATUS.md`.

### 2. Missing Dependencies

- **Required dependencies missing:** **None.** All runtime and dev dependencies are installed and pinned in `pnpm-lock.yaml` (358 unique third-party packages, 100% AGPL-3.0-compatible).
- **Future Phase 5B / v1.0 FOSS libraries not yet added (defer until implementing those features):**
  - Markdown renderer + sanitizer (`react-markdown` + `rehype-sanitize`, MIT) for rich Markdown notes.
  - Lightweight magic-byte signature validator (pure TypeScript implementation or MIT `file-type`) for attachment uploads.
  - Optional i18n message loader (pure TypeScript dictionary or MIT `next-intl`).

### 3. Missing API Keys

- **Required external API keys missing:** **ZERO.**
- ResourceVault does **not** require OpenAI, Anthropic, Gemini, Algolia, Clerk, Auth0, Supabase, AWS, SendGrid, Sentry, or metadata API keys to build, run, self-host, or operate its MCP server and browser extension.

### 4. Missing Credentials

- **Local development:** **None strictly required** (embedded PGlite + local dev fallback secret + console email work out of the box), though copying `.env.example` -> `.env` is recommended if running against local Docker PostgreSQL.
- **Self-hosted production (needed only when deploying to a server):**
  - Unique random `AUTH_SECRET` (64 hex chars, generated locally).
  - Strong `POSTGRES_PASSWORD` (generated locally, replacing dev default `resourcevault`).
  - Optional `SMTP_USER` / `SMTP_PASS` (only if setting `EMAIL_PROVIDER=smtp` for multi-user email delivery).
- **MCP / Extension runtime:** Self-issued ResourceVault Personal Access Tokens (`rv_live_...`), minted locally by each user via `/extension/connect` or `POST /api/v1/workspaces/:wsId/tokens` — never provided by a third party.

### 5. Missing Permissions

- **Application RBAC & PAT scopes:** Fully implemented (4 roles: `owner`, `admin`, `editor`, `viewer`; PAT scopes: `resources:read`, `resources:write`, `resources:delete`, `collections:write`, `tags:write`, `export:read`, `sync:read`).
- **GitHub Workflows:** Minimal least-privilege `permissions` are configured in `ci.yml` (`contents: read`) and `release.yml` (scoped per job).
- **Missing operational/runtime permissions:** None locally; on a Linux production server, `/data/storage` must remain writable by container UID `1001` (`nextjs`), and on GitHub Actions, workflow package write access must be enabled in repo settings before pushing the first release tag for GHCR.

### 6. Missing External Accounts

- **For local development & private self-hosting:** **ZERO external accounts required.**
- **Only when publishing publicly on GitHub:** A GitHub account/organization to host the Git repository, run GitHub Actions (`ci.yml` / `release.yml`), and publish free GHCR container images.
- **Only when optionally launching store/cloud/email features later (all deferrable):**
  - SMTP email provider or self-hosted mail server (only for multi-user public instances requiring real emails).
  - Domain registrar + DNS host (only for public HTTPS hosting).
  - Chrome Web Store / Edge Add-ons / Firefox AMO accounts (only when ready to publish browser extensions to public stores).
  - Cloud hosting provider (only if deploying a public managed/demo instance).

### 7. Missing Environment Variables

- **Local workspace file:** `.env` does not exist yet (`.env.example` is present).
- **Defined & validated in `@rv/config` (`packages/config/src/env.ts`) but NOT YET WIRED at runtime (5 variables):**
  1. `LOG_LEVEL`
  2. `STORAGE_PROVIDER` (only `local` supported; not branched at runtime)
  3. `UPLOAD_MAX_THUMBNAIL_BYTES`
  4. `METADATA_FETCH_ENABLED`
  5. `METADATA_FETCH_TIMEOUT_MS` / `METADATA_FETCH_MAX_BYTES` (3 metadata vars)
- **Not yet created (only if/when optional features are built later):** OAuth vars (`GOOGLE_CLIENT_ID`, `GITHUB_CLIENT_ID`, etc.) and S3 storage vars are intentionally absent because those optional integrations are not implemented.

### 8. Missing Infrastructure

- **Local Docker Engine:** Docker Desktop's Linux daemon is installed (`v29.9.3`) but **not running** on this Windows host, preventing local execution of `docker build`, `docker compose up -d`, and container volume backup/restore drills.
- **Git Remote:** No Git repository remote is configured and no initial commit has been created yet, so `.github/workflows/ci.yml` (`verify` + `docker-smoke`) has not executed on a Linux runner yet.
- **Placeholder Owner Strings:** `OWNER` placeholders remain in `.github/ISSUE_TEMPLATE/config.yml`, `README.md`, `docs/deployment/INSTALLATION.md`, `docs/deployment/SELF_HOSTING.md`, and `docs/ROADMAP.md` pending creation/naming of the real GitHub repository.

### 9. Incomplete Integrations

1. **File Attachments (Phase 5B):** Storage library (`LocalStorageProvider`) and `attachments` DB table exist; missing magic-byte MIME validation, `/api/v1/workspaces/:wsId/attachments` upload/download routes with sandboxed headers (`CSP: default-src 'none'; sandbox`, `Content-Disposition: attachment`), and dashboard upload/download UI.
2. **Direct URL Metadata & Favicon Fetcher (Phase 5B):** Env vars exist in `@rv/config`; missing DNS-pinned SSRF-guarded HTTP fetcher service and `/api/v1/workspaces/:wsId/metadata/fetch` endpoint + Add Resource auto-fill wiring.
3. **Auth Email Verification & Password Reset UI:** Better Auth backend endpoints and `ConsoleEmailProvider`/`SmtpEmailProvider` work and are tested; missing dedicated web UI pages `/verify-email`, `/forgot-password`, and `/reset-password` (only `/sign-in` and `/sign-up` exist).
4. **Team Collaboration, Bulk Ops & Settings UI (Phase 5B):** DB tables (`workspace_invitations`, `audit_logs`, `user_settings`) exist; missing bulk resource operations API/UI, workspace member/invitation/custom-type/audit-log REST endpoints, and User/Workspace Settings UI.
5. **Rich Markdown Note Rendering:** Notes safely render as escaped plain text; `rehype-sanitize` Markdown rendering is not wired yet.
6. **Internationalization (i18n):** UI strings are inline English; externalized message catalog is not implemented yet.
7. **MCP OAuth 2.1 Remote Connectors (Optional Future):** Streamable HTTP MCP uses Bearer PATs (`Authorization: Bearer rv_...`). Third-party SaaS connectors that mandate MCP OAuth 2.1 Dynamic Client Registration (e.g., some hosted ChatGPT connectors) cannot connect without a future OAuth layer.

### 10. Broken or Untested Functionality

- **Broken functionality found:** **None** across all implemented features (`114/114` Vitest, `10/10` Playwright E2E, `12/12` builds/typechecks, `0` lint/format errors, `358/358` license audit pass).
- **Untested in live external environments (must not be claimed verified until run):**
  1. Live Docker container image builds (`Dockerfile`, `Dockerfile.mcp`) and `docker compose up -d --build` persistence across restarts.
  2. Live Docker volume backup/restore (`infrastructure/scripts/backup.{sh,ps1}`, `restore.{sh,ps1}`).
  3. Real SMTP server delivery over TLS (`EMAIL_PROVIDER=smtp` is unit/factory-tested via `SmtpEmailProvider` config, not tested against a live external SMTP server or live Mailpit container).
  4. Live manual connection from third-party AI desktop clients (Claude Desktop, Cursor, VS Code, Windsurf, ChatGPT, Gemini CLI, Kimi) — verified at MCP SDK protocol level only.
  5. Live manual load of `apps/extension/dist/chrome` and `apps/extension/dist/firefox` inside real Chromium/Firefox browser profiles — verified via unit + live PG17 HTTP integration tests + manifest/bundle assertions only.
  6. First real GitHub Actions execution of `.github/workflows/ci.yml` and `.github/workflows/release.yml`.

### 11. Security Concerns

| Severity   | Finding                                                                                 | Current Mitigation                                                                                                                                                    | Required Fix Before `v1.0.0`                                                                                 |
| ---------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| **High**   | **No built-in HTTP rate limiting** on `/api/auth/*`, `/api/v1/*`, or MCP HTTP endpoints | Documented requirement to place reverse-proxy rate limiting in front of public instances (`SECURITY.md`, `README.md`)                                                 | Implement zero-Redis sliding-window `RateLimiter` in `@rv/api` (in-memory + optional PG store per ADR-006)   |
| **Medium** | **No app-wide `Content-Security-Policy` header** in `apps/web/next.config.ts`           | 4 core security headers (`nosniff`, `DENY`, `Referrer-Policy`, `Permissions-Policy`), React escaping, `http:`/`https:` URL allowlist, and sandbox CSP on HTML exports | Add strict app-wide `Content-Security-Policy` compatible with Next.js App Router                             |
| **Medium** | **Magic-byte sniffing not yet in `LocalStorageProvider`**                               | No HTTP file upload endpoint is exposed yet (zero live attack surface today)                                                                                          | Enforce magic-byte validation + sandboxed serving headers before adding attachment upload/download routes    |
| **Low**    | **Local dev fallback `AUTH_SECRET` in `packages/auth/src/server.ts:19`**                | Strictly blocked when `NODE_ENV=production` (`packages/config/src/env.ts:62-81` rejects missing, `<32` char, or placeholder secrets)                                  | Keep production guard intact; remind users to generate a fresh secret in `.env`                              |
| **Low**    | **Single-file `OWNER` placeholders in `.github/ISSUE_TEMPLATE/config.yml`**             | Annotated with `# PRE-PUBLISH` warning                                                                                                                                | Replace `OWNER` with real GitHub org/username before pushing so security advisory link resolves to your repo |

### 12. Future Deployment Requirements (Deferred Until Launch)

- **GitHub Public Preview (`v0.1.0-alpha.1`):** Create GitHub repo, replace `OWNER` placeholders, push `main`, confirm CI `verify` + `docker-smoke` green, then push tag `v0.1.0-alpha.1`.
- **Self-Hosted Public VPS:** Linux VPS with Docker Engine, domain + DNS record, `./Caddyfile` (`CADDYFILE_PATH=./Caddyfile`), strong `.env` (`AUTH_SECRET`, `POSTGRES_PASSWORD`, `APP_URL`, `NEXT_PUBLIC_APP_URL`), optional SMTP relay, reverse-proxy rate limiting, and scheduled `backup.sh`.
- **Browser Store Distribution (Post-`v0.1`):** Update Firefox `gecko.id` if domain differs from `resourcevault.app`, create free AMO / Edge accounts (and optional $5 Chrome Web Store account) when ready for public store listing.

### 13. Recommended Next Actions (Ordered)

1. **Immediate (Local Ops Verification — Zero Accounts):** Start Docker Desktop locally and run a live `docker compose up -d --build`, `backup.ps1` / `restore.ps1` drill, and optional `apps/extension/dist/{chrome,firefox}` manual browser load check.
2. **Before First Public GitHub Push (`v0.1.0-alpha.1` Preview):** Decide your GitHub repository owner/name, replace `OWNER` placeholders, commit and push to `main`, and verify `.github/workflows/ci.yml` (`verify` + `docker-smoke`) passes on Linux runners.
3. **Next Engineering Phase (`Phase 5B + v1.0.0 Hardening`):**
   - Implement zero-Redis `RateLimiter` + app-wide strict `Content-Security-Policy`.
   - Implement file attachment upload/download routes (magic-byte sniffing + sandboxed headers) and SSRF-hardened URL metadata fetcher.
   - Build `/verify-email`, `/forgot-password`, `/reset-password` pages, bulk actions, User/Workspace Settings & Audit Log viewer UI, `rehype-sanitize` Markdown rendering, and i18n catalog.
