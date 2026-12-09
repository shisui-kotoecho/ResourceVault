# ResourceVault — Independent Production Security & Release Audit

- **Audit Date:** 2026-12-06
- **Scope:** Full-repository independent security, configuration, UI fidelity, licensing, and release-readiness audit following Docker Compose verification (`12/12`) and Phase 5B hardening
- **Baseline Deployment:** Running local Docker Compose stack (`resourcevault-postgres`, `resourcevault-web`, `resourcevault-mcp`) with persistent volumes `resourcevault_pgdata` and `resourcevault_storage` preserved intact throughout the audit
- **Audit Verdict:** **B. READY FOR PUBLIC BETA** (see [`docs/FINAL_RELEASE_READINESS.md`](./FINAL_RELEASE_READINESS.md) for the full release decision)

---

## 1. Executive Summary

An independent, adversarial review of the ResourceVault codebase, runtime security controls, production Docker/Caddy configuration, UI rendering, and all 457 installed third-party packages confirmed that the modular monolith architecture, workspace scoping, Better Auth + RBAC + scoped PAT enforcement, magic-byte attachment validation, DNS-pinned SSRF protection, and MCP security boundaries are solidly engineered and verified against live PostgreSQL 17 and Docker containers.

However, independent inspection and adversarial testing identified **6 concrete security/reliability defects** (3 High, 3 Medium) that were **remediated and regression-tested during this audit**, along with **6 residual limitations** that keep ResourceVault at **Public Beta** rather than **General Public Multi-Replica Production** today—most notably:

1. **Per-process in-memory rate limiting** (resets on restart and is not shared across multiple replicas; also collapses unauthenticated direct callers into `"ip:direct"` when `TRUST_PROXY=false`).
2. **`'unsafe-inline'` retained in `script-src` and `style-src` CSP directives** (pending nonce-based CSP middleware for strict XSS mitigation).
3. **Unencrypted backup archives at rest** (`backup.sh` / `backup.ps1` verify SHA-256 integrity, but output plaintext dumps requiring operator-side encryption before off-site storage).
4. **Unverified external production integrations** (live external SMTP delivery, public HTTPS/ACME Caddy termination on a real domain, multi-replica failover, GitHub Actions CI run, and live desktop MCP client connections).

---

## 2. Domain-by-Domain Independent Inspection

### 2.1 Authentication & Sessions

- **Inspected:** `packages/auth/src/server.ts`, `packages/auth/src/email.ts`, `apps/web/src/app/api/auth/[...all]/route.ts`, `apps/web/src/app/(auth)/{sign-in,sign-up,forgot-password,reset-password,verify-email}/page.tsx`.
- **Verified Controls:**
  - Better Auth runs with PostgreSQL Drizzle adapter, random `AUTH_SECRET` enforced at >= 32 characters in production with placeholder-string rejection (`packages/config/src/env.ts:62-81`).
  - Session cookies verified live on Docker with `HttpOnly` and `SameSite=Lax`; `useSecureCookies` auto-enables when `APP_URL` starts with `https://`.
  - Email verification (`AUTH_REQUIRE_EMAIL_VERIFICATION`) and password reset flows are implemented with dedicated UI pages and verified via `ConsoleEmailProvider` in Vitest (`tests/integration/auth-and-authorization.test.ts`).
  - Session-authenticated state-changing `/api/v1/*` routes enforce same-origin CSRF checks (`Origin`/`Referer` allowlist + `Sec-Fetch-Site: cross-site` rejection in `apps/web/src/lib/api-helpers.ts:231-285`).
- **Residual Notes:**
  - `SmtpEmailProvider` uses standard `nodemailer` with TLS options, but delivery against an external SMTP relay has not been tested live in this environment.
  - Active session listing/revocation UI (revoking individual browser sessions from `/settings`) is not yet implemented.

### 2.2 Authorization, RBAC & Workspace Isolation

- **Inspected:** `packages/auth/src/permissions.ts`, `packages/auth/src/tokens.ts`, `packages/api/src/{resources,collections,tags,attachments,settings-and-audit,sync,tokens,import-export}.ts`, `apps/web/src/lib/api-helpers.ts`.
- **Verified Controls:**
  - Identity is always derived server-side from verified Better Auth session cookies or SHA-256 hashed Personal Access Tokens (`rv_...`); client-supplied `userId`/`workspaceId` values are never trusted.
  - All 4 roles (`owner`, `admin`, `editor`, `viewer`) enforce least-privilege checks via `AuthorizationService`, and PAT permissions are computed as the **intersection** of token scopes and live database workspace role—meaning runtime role downgrades take effect immediately.
  - Cross-workspace isolation was verified across Vitest (`auth-and-authorization.test.ts`, `extension-api.test.ts`, `attachments-and-metadata.test.ts`), Playwright (`core-features.spec.ts`), and live Docker probes (User B receives `403` on Workspace A's `/resources`, `/audit-logs`, `/members`, and `/attachments/:id/download`).
  - Database trigger migration `0001_search_triggers_and_workspace_integrity.sql` enforces same-workspace foreign-key integrity at the PostgreSQL layer as defense-in-depth.

### 2.3 Rate Limiting Audit (Zero-Redis Deep Dive)

- **Inspected:** `packages/api/src/rate-limit.ts`, `apps/web/src/lib/api-helpers.ts`, `apps/web/src/app/api/auth/[...all]/route.ts`, `apps/mcp/src/http.ts`.
- **Implementation Analysis:**
  - Uses `InMemorySlidingWindowRateLimiter` storing per-key millisecond timestamps in a `Map<string, number[]>`, capped at `maxKeys = 10_000` with opportunistic pruning (`pruneIntervalMs = 60_000`) and FIFO oldest-key eviction when capacity is reached (`packages/api/src/rate-limit.ts:115-169`).
  - Policies configured: `auth` (30/60s), `failedAuth` (30/60s, added during audit), `apiRead` (300/60s), `apiWrite` (120/60s), `upload` (30/60s), `metadataFetch` (30/60s), `importExport` (15/60s), `mcp` (180/60s). Better Auth additionally enforces its own built-in endpoint rate limits (verified live returning `429` on burst sign-ups).
- **Findings Identified & Fixed:**
  1. **Pre-auth credential brute-force amplification (FIXED — `AUD-01`):** Previously, `requireAuthenticatedActor()` authenticated cookies/PATs against PostgreSQL before any rate-limit check ran on `/api/v1/*`, allowing an attacker sending random invalid `Bearer rv_...` tokens to force unbounded PostgreSQL lookups without hitting `429`. Fixed by adding `RATE_LIMIT_POLICIES.failedAuth`, checking `assertRateLimitNotExhausted()` before DB lookups, and recording `failedAuth` consumption on `UNAUTHORIZED` / `INVALID_TOKEN`.
  2. **`X-Forwarded-For` leftmost IP spoofing (FIXED — `AUD-02`):** Previously, `extractClientIp()` read `x-forwarded-for.split(",")[0]` (the client-controlled leftmost entry) when `TRUST_PROXY=true`, allowing trivial rate-limit bypass by rotating a spoofed `X-Forwarded-For` header. Fixed to prefer proxy-overwritten `X-Real-IP` first, falling back to the **rightmost** `X-Forwarded-For` hop, and updated `infrastructure/docker/Caddyfile.example` to pass `header_up X-Forwarded-For {remote_host}` alongside `header_up X-Real-IP {remote_host}`.
- **Residual Architectural Limitations (OPEN — `AUD-07`):**
  1. **Per-process & non-persistent:** State lives in Node.js heap memory; rate-limit counters reset on container restart and are multiplied by `N` across `N` horizontal replicas.
  2. **Shared `"ip:direct"` bucket when `TRUST_PROXY=false`:** Next.js App Router Web `Request` objects do not expose the underlying TCP `socket.remoteAddress`. Without a trusted reverse proxy setting `X-Real-IP`/`X-Forwarded-For`, all unauthenticated callers share a single `"ip:direct"` bucket—meaning one unauthenticated flooder can rate-limit other unauthenticated direct callers on `/api/auth/*` or `failedAuth` (authenticated callers are keyed by `actor.userId` so they remain isolated).
  3. **Memory / key eviction under distributed botnet flood:** Capping at `10_000` keys prevents heap OOM (~1–4 MB worst-case), but a distributed flood across >10,000 distinct IPs will evict earlier entries via FIFO, shortening their effective window.
- **Is a PostgreSQL-Backed Shared Rate Limiter Necessary? (Zero-Redis Assessment):**
  - **Single-node self-hosted deployments (Docker Compose + Caddy/Nginx):** **Not strictly required** if operators deploy behind Caddy/Nginx with `TRUST_PROXY=true` and reverse-proxy edge throttling (`rate_limit` / `limit_req_zone`).
  - **Multi-replica or public internet cloud deployments:** **YES — required before declaring Production GA.** Because ResourceVault strictly avoids mandatory Redis (ADR-006), the existing `RateLimiter` interface (`packages/api/src/rate-limit.ts:22-26`) should be backed by an additive `UNLOGGED` PostgreSQL `rate_limit_buckets` table using atomic `INSERT ... ON CONFLICT DO UPDATE` fixed/sliding-window counters plus periodic cleanup.

### 2.4 Content Security Policy & HTTP Security Headers

- **Inspected:** `apps/web/next.config.ts`, `apps/web/src/app/api/v1/workspaces/[wsId]/attachments/[attachmentId]/download/route.ts`, `apps/web/src/app/api/v1/workspaces/[wsId]/export/route.ts`.
- **Verified Live on Docker (`/sign-in`, `/settings`):**
  - `Content-Security-Policy`: `default-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; object-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self'` (`'unsafe-eval'` cleanly omitted in production).
  - `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`, `Cross-Origin-Opener-Policy: same-origin`, `X-Permitted-Cross-Domain-Policies: none`.
  - Attachment downloads and workspace exports return `Content-Security-Policy: default-src 'none'; sandbox`, `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, and `Cache-Control: private, no-store`.
- **Residual Gap (`AUD-08`):** `'unsafe-inline'` in `script-src` weakens CSP defense against script injection if an XSS sink were ever introduced. Replacing `'unsafe-inline'` with per-request cryptographic nonces (`'nonce-...' 'strict-dynamic'`) via Next.js `proxy.ts` is required for strict production CSP.

### 2.5 SSRF Protection

- **Inspected:** `packages/api/src/metadata.ts`, `apps/web/src/app/api/v1/workspaces/[wsId]/metadata/fetch/route.ts`.
- **Verified Controls:**
  - Rejects non-`http:`/`https:` schemes, credentials in URLs (`user:pass@host`), non-standard ports (restricted to `80` and `443`), metadata/loopback/private/link-local/CGNAT/ULA/reserved IPv4 & IPv6 literals, decimal/hex/octal IPv4 obfuscation (`2130706433`, `0x7f000001`), IPv4-mapped IPv6 (`[::ffff:127.0.0.1]`), and internal Docker service hostnames (`http://postgres:5432/`).
  - Resolves DNS via `dns.lookup(..., { all: true })`, validates **every** returned A/AAAA address, and pins the TCP socket to the validated IP via a custom `http.request`/`https.request` `lookup` callback (preventing TOCTOU DNS rebinding) while preserving TLS SNI (`servername`).
  - Enforces manual redirect following (max 3 hops) with full SSRF validation on every hop, strict 5s timeout, 1 MiB byte cap, and immediate abort on non-HTML `Content-Type`.
- **Findings Fixed During Audit (`AUD-05`):**
  1. Added enforcement of per-user `user_settings.fetchMetadataEnabled` opt-out (`403 FORBIDDEN`) in addition to server-wide `METADATA_FETCH_ENABLED`.
  2. Restricted outbound ports strictly to `80` and `443` (blocking internal service probes such as `:22`, `:5432`, `:6379`).
  3. Preserved `ApiServiceError(403, "FORBIDDEN")` thrown on blocked redirects instead of wrapping it as `422`.
  4. Added early abort on non-HTML `Content-Type` responses before buffering bytes.

### 2.6 Attachment Upload & Download Security

- **Inspected:** `packages/storage/src/magic-bytes.ts`, `packages/storage/src/local.ts`, `packages/api/src/attachments.ts`, `packages/api/src/resources.ts`, `apps/web/src/app/api/v1/workspaces/[wsId]/resources/[id]/attachments/route.ts`, `.../attachments/[attachmentId]/download/route.ts`.
- **Verified Controls:**
  - Pure-TypeScript magic-byte sniffing allows only safe binary/text formats (`PNG`, `JPEG`, `WEBP`, `GIF`, `PDF`, `TXT`, `MD`, `JSON`, `CSV`) and explicitly blocks SVG, HTML, executables, and MIME-spoofed files (verified live: HTML claiming `image/png` -> `400`, SVG -> `400`).
  - Filenames are stripped of path segments (`../../etc/safe-audit.png` -> `safe-audit.png`), and `LocalStorageProvider` independently rejects `..`, null bytes, and escaping paths via `path.resolve` prefix assertions.
- **Findings Fixed During Audit:**
  1. **Pre-buffering multipart DoS guard (`AUD-03`):** Added `Content-Length` ceiling check (`UPLOAD_MAX_FILE_BYTES + 128 KiB`) before `request.formData()` and `fileEntry.size` check before `fileEntry.arrayBuffer()`, returning `413 PAYLOAD_TOO_LARGE` without buffering huge payloads into Node.js memory.
  2. **Orphaned attachment blob cleanup (`AUD-04`):** `ResourceService.deletePermanently()` and `emptyTrash()` previously relied solely on SQL `ON DELETE CASCADE`, leaving orphaned attachment files on disk. Fixed to collect `attachments.storageKey` inside the transaction and delete those blobs from `LocalStorageProvider` after commit (verified via Vitest and live Docker test).
- **Residual Note:** No built-in antivirus scanning (e.g., ClamAV). Acceptable for private self-hosting; public multi-tenant hosts accepting untrusted uploads should add async scanning or tighten allowed types.

### 2.7 Markdown Sanitization & XSS Defense

- **Inspected:** `apps/web/src/components/dashboard/safe-markdown.tsx`, `apps/web/src/components/dashboard/safe-markdown-config.ts`, `apps/web/src/components/dashboard/safe-markdown.test.ts`, `packages/validation/src/common.ts`.
- **Verified Controls:**
  - Renders notes via `react-markdown` + `remark-gfm` + `rehype-sanitize` with a strict allowlist schema (`defaultSchema` restricted to `http:`, `https:`, `mailto:`, stripping `<script>`, `<iframe>`, `<object>`, `<embed>`, `<svg>`, `<style>`, `on*` attributes, and `javascript:`/`data:` URLs).
  - External links always carry `target="_blank" rel="noopener noreferrer nofollow"`.
  - API Zod validation (`packages/validation/src/common.ts`) rejects `javascript:` and `data:` URLs on resource creation/update (verified live: both return `400`).
  - Zero occurrences of `dangerouslySetInnerHTML` across `apps/web`.

### 2.8 MCP Server Security

- **Inspected:** `apps/mcp/src/http.ts`, `apps/mcp/src/cli.ts`, `packages/mcp-core/src/*`, `tests/integration/mcp-server.test.ts`.
- **Verified Controls:**
  - Zero direct PostgreSQL imports or connections (`tests/integration/boundaries.test.ts` enforces architectural boundary). Every tool delegates through the authenticated `/api/v1/*` HTTP API.
  - Streamable HTTP (`POST /mcp`) enforces `Origin` allowlist (`403` DNS-rebinding defense), mandatory `Bearer rv_...` token preflight (`401` + `WWW-Authenticate` before touching MCP handlers), per-token & per-IP rate limiting (`429`), 1 MiB body size cap (`413` + `Connection: close`), secret redaction in logs/errors, and immediate PAT revocation enforcement (verified live on Docker).
  - Destructive tools (`trash_resource`, `delete_collection`) require explicit `confirm: true` (`CONFIRMATION_REQUIRED` verified live on Docker).
- **Observation:** Under heavy parallel Windows CPU load during `pnpm test`, early `413 Connection: close` rejection on a 1 MiB `fetch()` POST can occasionally trigger a Windows TCP `RST` (`ECONNRESET`) before undici reads the `413` response (RFC 9112 §9.6 tear-down race); keeping `Connection: close` is the correct security choice to prevent keep-alive socket poisoning.

### 2.9 Browser Extension Security

- **Inspected:** `apps/extension/src/lib/{storage,api-client}.ts`, `apps/extension/manifest.*.json`, `apps/extension/src/extension.test.ts`.
- **Verified Controls:**
  - Zero password storage; uses scoped PATs (`rv_...`) generated via authenticated `/extension/connect` handoff.
  - Reuses `/api/v1/*` exclusively with zero duplicated business logic; warns on non-HTTPS remote server URLs.
  - Chrome (`manifest.chrome.json`) and Firefox (`manifest.firefox.json`) bundles build cleanly (`pnpm build`) and pass 16 unit + 5 PostgreSQL HTTP integration tests.
- **Residual Note (`AUD-11`):** PAT is stored in browser-managed `chrome.storage.local` (standard WebExtension storage; inaccessible to web pages, but readable by processes running under the same OS user profile). Live loading inside desktop Chrome/Firefox browsers has not been manually tested in this automated environment.

### 2.10 Database Migrations, Backup/Restore & Production Configuration

- **Inspected:** `packages/database/migrations/{0000_initial_schema.sql,0001_search_triggers_and_workspace_integrity.sql}`, `.env.example`, `packages/config/src/env.ts`, `docker-compose.yml`, `infrastructure/compose/docker-compose.prod.yml`, `infrastructure/docker/Caddyfile.example`, `Dockerfile`, `infrastructure/docker/Dockerfile.mcp`, `infrastructure/scripts/{backup.sh,backup.ps1,restore.sh,restore.ps1}`.
- **Verified Controls:**
  - Migrations are idempotent and tracked via Drizzle's migration journal; auto-migration runs cleanly via `entrypoint.sh` (`db-init.mjs`).
  - Both `resourcevault-web` (`uid=1001(nextjs)`) and `resourcevault-mcp` (`uid=1001(mcp)`) run as non-root users (verified via `docker exec ... id`).
  - `docker-compose.yml` binds PostgreSQL (`127.0.0.1:5432`) and MCP (`127.0.0.1:3100`) to loopback only; `docker-compose.prod.yml` exposes only Caddy `:80`/`:443` publicly, validates required secrets (`POSTGRES_PASSWORD`, `AUTH_SECRET`), and now enforces `security_opt: [no-new-privileges:true]` and `cap_drop: [ALL]` on `web` and `mcp` (`AUD-06`).
  - Backup & restore scripts verify SHA-256 checksums (`checksums.sha256`), and full round-trip backup/restore was verified on a live test database (`docs/DOCKER_VERIFICATION_REPORT.md`) and via `pnpm verify:clean`.
- **Residual Gaps:**
  - **`AUD-09` (Medium):** `backup.sh` and `backup.ps1` create unencrypted `postgres.dump` and `storage.tar.gz` archives. Operators must encrypt backups (e.g., `age`, `gpg`, or `restic`) before copying to off-site storage.
  - **`AUD-10` (Low):** `packages/config/src/env.ts` validates `LOG_LEVEL`, but server code does not yet wire a structured JSON logger honoring `LOG_LEVEL`. Additionally, if `getServerEnv()` throws a `ZodError` at request time due to server misconfiguration, `handleApiError` returns `400 VALIDATION_ERROR` instead of `500 INTERNAL_ERROR`. Also, `playwright.config.ts` uses `next start` under `CI=1` alongside `output: "standalone"` (emitting a Next.js startup warning).

### 2.11 Internationalization (i18n)

- **Inspected:** `apps/web/src/i18n/{messages.ts,index.tsx,i18n.test.ts}`.
- **Status (`AUD-12` — Partially Implemented):** Five locale catalogs (`en`, `es`, `de`, `fr`, `bn`) exist with complete key-parity unit tests and zero XSS/HTML interpolation risks. SSR defaults to `"en"` and hydrates user preference from `localStorage` (`rv-locale`). Core navigation and Settings strings are localized, while several modal, dialog, and toast strings remain inline English.

---

## 3. Vulnerability & Findings Summary

| ID     | Severity                       | Domain              | Status    | Evidence (`file:line`)                                                                            | Summary & Remediation                                                                                                             |
| ------ | ------------------------------ | ------------------- | --------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| AUD-01 | **High**                       | Rate Limiting       | **Fixed** | `packages/api/src/rate-limit.ts:34-38`, `apps/web/src/lib/api-helpers.ts:183-228`                 | Pre-auth PAT brute force could trigger unbounded DB lookups. Added `failedAuth` (30/60s/IP) pre-check + failure increment.        |
| AUD-02 | **High**                       | Proxy / IP Spoof    | **Fixed** | `apps/web/src/lib/api-helpers.ts:133-157`, `infrastructure/docker/Caddyfile.example:25-27`        | `TRUST_PROXY=true` trusted spoofable leftmost `X-Forwarded-For[0]`. Switched to `X-Real-IP` first, rightmost `XFF` second.        |
| AUD-03 | **High**                       | Upload DoS          | **Fixed** | `apps/web/src/app/api/v1/workspaces/[wsId]/resources/[id]/attachments/route.ts:45-77`             | Oversized multipart uploads were buffered before size checks. Added pre-`formData()` `Content-Length` & `file.size` `413` guards. |
| AUD-04 | **Medium**                     | Storage Hygiene     | **Fixed** | `packages/api/src/resources.ts:440-545`                                                           | Permanent resource delete / empty trash orphaned attachment blobs on disk. Added post-commit blob deletion.                       |
| AUD-05 | **Medium**                     | SSRF Hardening      | **Fixed** | `packages/api/src/metadata.ts:28-32,120-290`                                                      | Enforced per-user `fetchMetadataEnabled` opt-out (`403`), port `80`/`443` allowlist, redirect `403` preservation, non-HTML abort. |
| AUD-06 | **Medium**                     | Prod Infra & CI     | **Fixed** | `infrastructure/compose/docker-compose.prod.yml:40-75`, `tests/e2e/dashboard.spec.ts:80`          | Added `no-new-privileges:true` + `cap_drop: [ALL]` to prod `web`/`mcp`; fixed Next.js 16 prod `__next-route-announcer__` E2E bug. |
| AUD-07 | **High (SaaS) / Low (1-Node)** | Rate Limiting       | **Open**  | `packages/api/src/rate-limit.ts:105-210`                                                          | In-memory limiter resets on restart and is per-process (multi-replica gap); `TRUST_PROXY=false` shares `"ip:direct"` bucket.      |
| AUD-08 | **Medium**                     | CSP                 | **Open**  | `apps/web/next.config.ts:10-24`                                                                   | `'unsafe-inline'` retained in `script-src` & `style-src` for Next.js RSC/Radix. Needs nonce-based `proxy.ts` CSP for GA.          |
| AUD-09 | **Medium**                     | Backup Security     | **Open**  | `infrastructure/scripts/backup.sh`, `infrastructure/scripts/backup.ps1`                           | Backup archives are checksum-verified but unencrypted plaintext at rest; require external encryption before off-site copy.        |
| AUD-10 | **Low**                        | Ops & Observability | **Open**  | `apps/web/src/lib/api-helpers.ts:346`, `packages/config/src/env.ts:19`, `playwright.config.ts:25` | Env `ZodError` maps to `400` instead of `500`; `LOG_LEVEL` not wired to structured logger; CI Playwright `next start` warning.    |
| AUD-11 | **Low**                        | Extension           | **Open**  | `apps/extension/src/lib/storage.ts`                                                               | PAT persisted in browser `chrome.storage.local` (no passwords stored; standard WebExtension model on shared OS profiles).         |
| AUD-12 | **Low**                        | i18n                | **Open**  | `apps/web/src/i18n/messages.ts`                                                                   | 5 locales wired for sidebar/settings; several modal and toast strings remain inline English.                                      |

---

## 4. UI Reference & Visual Quality Audit

- **Reference Path Verification:** The prompt referenced `E:\Software\Projects\ResourceVault\UI.png`. Direct filesystem inspection confirmed **`UI.png` does not exist at the repository root**. Per `AGENTS.md` and `docs/design/DESIGN_SPEC.md`, the canonical reference asset is **`docs/design/reference-dashboard.png`**.
- **Visual Comparison (`docs/design/reference-dashboard.png` vs `test-results/visual-validation/demo-desktop-1440x900.png`):**
  - **Layout & Density:** Fixed left sidebar (`#0C0C0E`), top utility bar (`Resources`, search, grid/list segmented switch, `Date` sort, `Filter`, high-contrast white `+ Add Resource`, theme/sync controls), 4-column KPI stat row (`Total Resources`, `Favorites`, `Collections`, `Tags Used`), and 4-column card grid closely reproduce the Square UI dark bookmark dashboard.
  - **Typography, Surface Hierarchy & Pills:** Dark OLED-grade card elevation (`#1E1E22` preview canvas with centered icon badge, top-right heart + overflow controls, crisp 2-line descriptions, semantic translucent tag pills) matches the design spec cleanly with zero visual overflow.
  - **Responsive Behavior:** Playwright automated layout assertions verified zero horizontal overflow and clean layout adaptation across Desktop (`1440×900`, 4-col), Tablet (`768×1024`, 2-col + drawer sidebar), and Mobile (`390×844`, 1-col + drawer sidebar), plus loading, empty, and error-recovery states.
  - **Minor Note:** The dev-mode screenshot captured Next.js's small bottom-left `N` dev indicator badge; production builds (`resourcevault-web`) do not render this indicator.

---

## 5. Open-Source Readiness & Dependency License Obligations Audit

- **Repository License:** GNU AGPL-3.0 (`LICENSE`).
- **Governance & OSS Artifacts Verified:** `README.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, `CHANGELOG.md`, `docs/{INSTALLATION,SELF_HOSTING,DEVELOPMENT,ARCHITECTURE,MCP,EXTENSION,ROADMAP}.md`, `.github/{ISSUE_TEMPLATE/*,PULL_REQUEST_TEMPLATE.md,workflows/ci.yml,workflows/release.yml}`.
- **Placeholder Status:** `OWNER` repository placeholders are intentionally preserved until the repository owner supplies their GitHub username/organization; no commits, tags, or pushes were performed.
- **Third-Party Dependency Audit (`pnpm audit:licenses` — 457 unique packages, 100% AGPL-3.0-compatible):**
  - **Standard Permissive (447 packages):** MIT (394), Apache-2.0 (25), ISC (15), BSD-2-Clause (8), BSD-3-Clause (5), 0BSD (1), MIT-0 (1). Standard copyright/license notice preservation applies (plus Apache-2.0 `NOTICE` retention where present).
  - **Non-Trivial / Special Obligation Licenses (10 packages across 5 licenses):**
    1. **`Apache-2.0 AND LGPL-3.0-or-later` (1 package — `@img/sharp-win32-x64@0.35.6` locally / `@img/sharp-linuxmusl-x64` in Alpine Docker image):** Bundled `libvips` native binaries used optionally by Next.js image optimization. Compatible with AGPL-3.0, **but distributing prebuilt Docker images carrying LGPL-3.0 binaries obligates distributors to include LGPL-3.0 notices and provide source/relinking compliance for `libvips`**.
    2. **`OFL-1.1` (1 package — `@fontsource/inter@5.3.0`):** SIL Open Font License 1.1 (FSF-approved free font license). **Obligation:** Retain the OFL copyright/license notice with bundled font assets and do not sell the font standalone.
    3. **`MPL-2.0` (2 packages — `lightningcss@1.33.0` + platform binary):** Weak file-level copyleft used only at CSS build time (Tailwind v4). Compatible with AGPL-3.0; source disclosure obligation applies only if modifying MPL-2.0 source files directly.
    4. **`CC-BY-4.0` (1 package — `caniuse-lite@1.0.30001829`):** Build-time browser-compatibility lookup table. **Obligation:** Retain attribution notice if redistributed; not shipped in runtime client output.
    5. **`BlueOak-1.0.0` (3 packages — `minimatch@11.0.10`, `@isaacs/nonrecursive-glob-match@1.1.0`, `graceful-fs@4.2.12`):** Permissive modern license used in build/tooling dependencies; compatible with AGPL-3.0 with standard attribution.

---

## 6. Post-Fix Verification Matrix

| Category                                                                        | Status                       | Evidence / Exact Result                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Unit & PostgreSQL Integration Tests (`pnpm test`)                               | **Verified**                 | **22/22 files, 132/132 tests passed** (includes new SSRF, orphan-blob, failed-auth rate-limit tests)                                                                                                                                                                                                                           |
| End-to-End Browser & UI Regression (`playwright` isolated on `:3105`)           | **Verified**                 | **10/10 Playwright Chromium E2E tests passed** (Desktop/Tablet/Mobile, CRUD, FTS, Sync, Multi-user isolation)                                                                                                                                                                                                                  |
| Static Quality (`format:check`, `lint`, `typecheck`, `build`, `audit:licenses`) | **Verified**                 | Prettier clean, ESLint `0` errors, TypeScript `12/12`, Production Build `12/12`, Licenses `457/457`                                                                                                                                                                                                                            |
| Clean Install & Backup/Restore Round-Trip (`pnpm verify:clean`)                 | **Verified**                 | Fresh migration, seeding, local storage, local auth, sync/409 conflict, backup/restore all passed                                                                                                                                                                                                                              |
| Live Docker Compose Stack & In-Place Update (`docker compose --profile mcp`)    | **Verified**                 | `postgres`, `web`, `mcp` all running & `healthy`; volumes `resourcevault_pgdata` & `resourcevault_storage` intact                                                                                                                                                                                                              |
| Live Adversarial Docker Probes (13 live checks against `:3000` & `:3100`)       | **Verified**                 | CSP/headers, CSRF 403, `javascript:`/`data:` 400, cross-ws 403, SSRF (`169.254.169.254`, `127.0.0.1:5432`, `2130706433`, `[::ffff:127.0.0.1]`, `postgres:5432`, `:22`, opt-out) 403, HTML/SVG upload spoof 400, sandbox download CSP, MCP RO PAT deny + instant revoke 401 + `CONFIRMATION_REQUIRED`, live auth `429` throttle |
| Production Compose Validation (`docker compose -f ... prod config -q`)          | **Verified (syntax/schema)** | Validated cleanly with `--profile mcp --profile proxy`                                                                                                                                                                                                                                                                         |
| Browser Extension Security & API Contract                                       | **Partially Verified**       | Chrome/Firefox bundles built + 16 unit & 5 PG HTTP tests passed; live desktop browser install not tested                                                                                                                                                                                                                       |
| Internationalization (`en`, `es`, `de`, `fr`, `bn`)                             | **Partially Verified**       | Key parity & rendering verified for sidebar/settings; remaining dialogs/toasts still inline English                                                                                                                                                                                                                            |
| Multi-Replica / Horizontal Scaling Rate Limiting                                | **Not Verified (Known Gap)** | In-memory rate limiter is per-process only; PostgreSQL shared limiter not yet implemented                                                                                                                                                                                                                                      |
| GitHub Actions CI & Release Workflows                                           | **Requires External Config** | Workflow YAML inspected (`ci.yml`, `release.yml`), not yet executed on GitHub; `OWNER` placeholders remain                                                                                                                                                                                                                     |
| Live External SMTP Relay & Public HTTPS/ACME Caddy Termination                  | **Requires External Config** | Requires real DNS domain, ports `80`/`443`, and external SMTP server credentials                                                                                                                                                                                                                                               |
| Live Desktop AI MCP Clients (Claude Desktop, Cursor, Windsurf, etc.)            | **Requires External Config** | Official `@modelcontextprotocol/sdk` HTTP & stdio transports verified in tests; 3rd-party GUI apps untested                                                                                                                                                                                                                    |
