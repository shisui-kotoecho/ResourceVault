# ResourceVault — Production Blockers Completion Report

- **Report Date:** 2026-12-06
- **Baseline:** Post-Independent Security Audit (`docs/INDEPENDENT_SECURITY_AUDIT.md`, initial verdict: `B. READY FOR PUBLIC BETA`)
- **Live Docker Baseline Preserved:** `resourcevault-postgres` (PostgreSQL 17), `resourcevault-web` (rebuilt in-place), `resourcevault-mcp` (`--profile mcp`) — all `healthy`, with `resourcevault_pgdata`, `resourcevault_storage`, and `.env` preserved intact
- **Updated Release Verdict:** **B. Public Beta (Production Candidate — All Code & Security Blockers Resolved; Awaiting External Staging Verification for `C. Production Ready`)**

---

## 1. Executive Summary

All five engineering and security blockers identified in [`docs/INDEPENDENT_SECURITY_AUDIT.md`](./INDEPENDENT_SECURITY_AUDIT.md) — plus an additional authorization scope defect uncovered during live browser extension verification — have been resolved, regression-tested, built, and validated against the live Docker Compose stack without introducing paid services, Redis, external dependencies, or destructive migrations.

| Phase       | Blocker / Audit Reference                                        | Resolution Status | Verification Evidence                                                                                                                            |
| ----------- | ---------------------------------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Phase 1** | PostgreSQL-backed shared rate limiting (`AUD-07`)                | **Resolved**      | Zero Redis; atomic `rate_limit_buckets` SQL upsert + auto-cleanup; `13/13` PG concurrency/multi-instance/failure tests; live Docker PG rows      |
| **Phase 2** | Strict nonce-based Content Security Policy (`AUD-08`)            | **Resolved**      | Next.js 16 `proxy.ts` + `CspNonceBridge`; **zero `'unsafe-inline'`** in `script-src` & `style-src`, **zero `'unsafe-eval'`**; E2E + live probe   |
| **Phase 3** | Authenticated encryption for backups at rest (`AUD-09`)          | **Resolved**      | Zero-dep OpenSSL `AES-256-GCM` + `HKDF-SHA256`; pre-restore verify; legacy compat; `4/4` tests + live Docker encrypted backup & DB restore       |
| **Phase 4** | Complete 5-locale i18n (`en`, `bn`, `es`, `fr`, `de`) (`AUD-12`) | **Resolved**      | Compile-time checked 240+ keys × 5 locales across auth, settings & dashboard; `3/3` parity tests + live compiled Chromium 5-locale render        |
| **Phase 5** | Browser extension Chrome/Firefox verification + PAT scope fix    | **Resolved**      | Chrome (`94.5 KB`) & Firefox (`94.6 KB`) MV3 builds; unpacked Chromium install; live Docker flow; fixed `moveToTrash` `resources:delete` scope   |
| **Phase 6** | Full regression suite, production build & live Docker probes     | **Passed**        | `457/457` licenses, `0` lint, `12/12` typecheck/build, `146/146` Vitest, `11/11` Playwright E2E, `13/13` live Docker security & extension probes |

### Official UI Reference Verification Note

- Checked `E:\Software\Projects\ResourceVault\UI.png`: file does not exist on disk (`Test-Path -> False`).
- Confirmed the canonical Square UI dark visual reference at [`docs/design/reference-dashboard.png`](./design/reference-dashboard.png) per [`AGENTS.md`](../AGENTS.md) and [`docs/design/DESIGN_SPEC.md`](./design/DESIGN_SPEC.md). Visual regression tests (`tests/e2e/reference-ui.spec.ts`) passed across desktop (`1440×900`), tablet (`1024×768`), and mobile (`390×844`) viewports with zero visual regressions after Phase 2 (CSP) and Phase 4 (i18n).

---

## 2. Phase-by-Phase Resolution Details

### Phase 1 — PostgreSQL-Backed Shared Rate Limiting (Zero Redis)

- **Key Files Created / Updated:**
  - `packages/database/src/schema/rate-limits.ts` & `packages/database/src/schema/index.ts` (`rate_limit_buckets` table)
  - `packages/database/migrations/0002_rate_limit_buckets.sql` & `packages/database/migrations/meta/_journal.json` (purely additive `CREATE TABLE IF NOT EXISTS`)
  - `packages/config/src/env.ts` & `.env.example` (`RATE_LIMIT_BACKEND`, `RATE_LIMIT_DB_FAILURE_MODE`, `RATE_LIMIT_WINDOW_MS`, and per-policy `RATE_LIMIT_*_MAX` overrides)
  - `packages/types/src/errors.ts` & `packages/api/src/errors.ts` (added `503 SERVICE_UNAVAILABLE`)
  - `packages/api/src/rate-limit.ts` & `packages/api/src/index.ts` (`PostgresSlidingWindowRateLimiter`, configurable env policy builder, DB failure mode handling)
  - `apps/web/src/lib/api-helpers.ts` (uses PostgreSQL-backed default limiter whenever `DATABASE_URL` is configured or `NODE_ENV=production`)
  - `packages/api/src/rate-limit.test.ts` (5 new PostgreSQL concurrency, multi-instance, cleanup, and DB failure-mode tests)
  - `docs/TECH_DECISIONS.md` (ADR-006 updated) & `docs/ARCHITECTURE.md` (19-table schema documented)
- **Engineering Highlights:**
  - Single atomic row-locked `INSERT ... ON CONFLICT (bucket_key) DO UPDATE ... WHERE (...) RETURNING` sliding-window counter computed from PostgreSQL's shared `now()` clock (`clock_timestamp` skew eliminated across replicas).
  - Automatic interval-throttled expired-row cleanup (`cleanupIntervalMs = 60_000`) plus explicit `cleanupExpired()`.
  - Documented database failure policies:
    - `RATE_LIMIT_DB_FAILURE_MODE=fallback` (default): logs a structured warning and degrades cleanly to a process-local `InMemorySlidingWindowRateLimiter` to maintain throttling without taking down traffic.
    - `RATE_LIMIT_DB_FAILURE_MODE=fail-closed`: rejects requests with HTTP `503 SERVICE_UNAVAILABLE`.
  - Preserves all existing policies (`auth`, `failedAuth`, `apiRead`, `apiWrite`, `upload`, `metadataFetch`, `importExport`) and makes every window/limit configurable via env vars.
- **Verification:**
  - Vitest (`rate-limit.test.ts` + `database-schema.test.ts`): **13/13 passed**, including a **24-way concurrent burst across 3 simulated instances** with limit `7` yielding exact `7 allowed / 17 denied`.
  - Live Docker PostgreSQL 17: additive migration `0002_rate_limit_buckets.sql` applied automatically on container restart; live traffic populated `12` rows across `auth`, `api_read`, `api_write`, `upload`, and `metadata_fetch` buckets, and automatic expired-bucket cleanup subsequently pruned expired rows (`12 -> 10`).

### Phase 2 — Strict Nonce-Based Content Security Policy

- **Key Files Created / Updated:**
  - `apps/web/src/lib/csp.ts` & `apps/web/src/lib/csp.test.ts` (`generateCspNonce`, `buildPageContentSecurityPolicy`, `API_JSON_CSP`, `isSandboxedContentRoute`)
  - `apps/web/src/proxy.ts` (Next.js 16 proxy generating a unique 128-bit cryptographic nonce per request, forwarding `x-nonce` so Next.js injects `nonce="..."` on SSR/RSC scripts, setting `API_JSON_CSP` (`default-src 'none'`) on JSON API routes, and bypassing `/export` & `/attachments/*/download` so their `default-src 'none'; sandbox` CSP stays untouched)
  - `apps/web/src/components/csp-nonce-bridge.tsx` (bridges server `x-nonce` into `globalThis.__webpack_nonce__` so Radix UI's `react-remove-scroll` / `get-nonce` attaches the per-request nonce to dynamic `<style>` elements)
  - `apps/web/src/app/layout.tsx` (`async`, reads `await headers()`, renders `<CspNonceBridge nonce={nonce} />`)
  - `apps/web/next.config.ts` (removed static `'unsafe-inline'` CSP while retaining `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, `COOP: same-origin`, `X-Permitted-Cross-Domain-Policies: none`)
  - `tests/e2e/csp.spec.ts` & `docs/ARCHITECTURE.md`
- **Production Header Verified Live on Docker (`GET /sign-in`):**
  ```text
  default-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; object-src 'none';
  script-src 'self' 'nonce-<128-bit-random>' 'strict-dynamic';
  style-src 'self' 'nonce-<128-bit-random>';
  img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self'; media-src 'self'; worker-src 'self' blob:
  ```
- **Documented Unavoidable Exceptions:**
  - **Production:** **Zero `'unsafe-inline'`** in both `script-src` and `style-src`; **zero `'unsafe-eval'`**. One harmless runtime observation: Zod v4 executes a caught `Function`/`eval` JIT capability probe on initial client schema boot, which Chromium's CSP silently blocks with zero runtime or console errors (`CONSOLE_ERRORS: []`).
  - **Development only (`NODE_ENV !== "production"`):** Retains `'unsafe-eval'` in `script-src` and `'unsafe-inline'` in `style-src` solely for Next.js Turbopack Fast Refresh / HMR (`buildPageContentSecurityPolicy({ nonce, isDevelopment: true })`).
- **Verification:** `csp.test.ts` (**4/4**), Playwright `csp.spec.ts` (**PASS**), compiled `next start` Chromium probe across `/sign-in`, `/sign-up`, `/forgot-password`, `/reset-password`, `/verify-email`, `/?demo=1` + Radix Dialog/DropdownMenu/Popover (**0 inline violations**, **0 console errors**, unique nonces), and live Docker probe (`no-unsafe-inline=true, no-unsafe-eval=true, uniqueNonces=true, apiDefaultNone=true`).

### Phase 3 — Authenticated Backup Encryption at Rest

- **Key Files Created / Updated:**
  - `infrastructure/scripts/backup-crypto.mjs` & `infrastructure/scripts/backup-crypto.d.mts`
  - `infrastructure/scripts/backup.ps1`, `infrastructure/scripts/backup.sh`, `infrastructure/scripts/restore.ps1`, `infrastructure/scripts/restore.sh`
  - `package.json` (added `"backup:keygen"` script)
  - `tests/integration/backup-encryption.test.ts`
  - `docs/deployment/SELF_HOSTING.md` (key generation, encrypted backup/restore, key rotation, and key-loss recovery documentation)
- **Cryptographic Design (Zero-Cost, Built-in OpenSSL `node:crypto`):**
  - 256-bit CSPRNG master keys (`RVBK1:<base64url>`), created with `0o600` permissions; refuses overwriting existing key files or placing keys inside the backup directory (`assertKeyOutsideDirectory`).
  - Per-file **HKDF-SHA256** subkey derivation (random 16-byte salt + archive label context) into chunked 64 KiB **AES-256-GCM** frames with unique 96-bit CSPRNG IVs and AAD binding the header, chunk index, and finality flag (prevents tampering, truncation, reordering, or cross-file substitution).
  - Pre-restore verification validates `checksums.sha256` **and** authenticates/decrypts every chunk in an ephemeral temp directory before touching PostgreSQL or `resourcevault_storage`, cleaning up plaintext staging files on exit/failure.
  - Preserves 100% backward compatibility with legacy plaintext backups (`postgres.dump` + `storage.tar.gz`) and never overwrites existing backup directories.
- **Verification:** `backup-encryption.test.ts` (**4/4 passed**, including wrong-key, bit-flip tampering, truncation, and cross-file substitution rejection) plus live Docker encrypted backup -> wrong-key rejection before DB modification (`WRONG_KEY_REJECTED=True`) -> full isolated DB (`resourcevault_enc_restore_test`) & temp volume restore (`18` tables, `17` seeded resource types; both temp targets cleaned up afterward).

### Phase 4 — Complete Internationalization (`en`, `bn`, `es`, `fr`, `de`)

- **Key Files Created / Updated:**
  - `apps/web/src/i18n/locales/{en,bn,es,fr,de}.ts` (240+ message keys per locale, strictly typed as `Readonly<Record<MessageKey, string>>`)
  - `apps/web/src/i18n/messages.ts`, `apps/web/src/i18n/index.tsx`, `apps/web/src/i18n/i18n.test.ts`
  - Wired `useI18n()` across `auth-shell.tsx`, `sign-in-form.tsx`, `sign-up-form.tsx`, `forgot-password-form.tsx`, `reset-password-form.tsx`, `verify-email-view.tsx`, `settings-view.tsx`, `stats-cards.tsx`, `dashboard-states.tsx`, `dashboard-sidebar.tsx`, `dashboard-toolbar.tsx`, `resource-card.tsx`, `resource-dialogs.tsx`, `import-export-dialog.tsx`, and `resource-vault-dashboard.tsx`.
- **Verification:**
  - `i18n.test.ts` (**3/3 passed**): verifies 100% key coverage, zero empty strings, and exact `{placeholder}` parity across `en`, `bn`, `es`, `fr`, and `de`.
  - Compiled production build Chromium probe confirmed live switching across all 5 locales (`document.documentElement.lang` updated and rendered `Welcome back` / `স্বাগতম` / `Bienvenido de nuevo` / `Bon retour` / `Willkommen zurück` and `Resources` / `রিসোর্স` / `Recursos` / `Ressources` / `Ressourcen` with zero console errors).

### Phase 5 — Browser Extension Verification & Authorization Defect Fix

- **Bundles Audited (`pnpm build`):**
  - Chrome MV3 (`apps/extension/dist/chrome`): `15` files, `94.5 KB` total, `manifest_version: 3`, `background.service_worker`, CSP `script-src 'self'; object-src 'none'`, `optional_host_permissions` (`http://*/*`, `https://*/*`), **0** `eval`/`Function`/`innerHTML` matches.
  - Firefox MV3 (`apps/extension/dist/firefox`): `15` files, `94.6 KB` total, `manifest_version: 3`, `background.scripts`, `browser_specific_settings.gecko.id`, CSP `script-src 'self'; object-src 'none'`, **0** `eval`/`Function`/`innerHTML` matches.
- **Security Bug Discovered & Fixed During Live Extension Verification:**
  - **Defect:** `ResourceService.moveToTrash()` (`packages/api/src/resources.ts:861`) previously checked only `resources:write`, allowing write-only scoped PATs (without `resources:delete`) to move resources to Trash despite Settings UI and documentation advertising `resources:delete` as governing Trash & permanent delete.
  - **Fix:** Updated `moveToTrash()` to explicitly require `actor.tokenScopes.includes("resources:delete")` for PAT actors (preserving `editor`/`admin`/`owner` session permissions), added a regression test in `packages/api/src/services.test.ts`, and verified `HTTP 403` live against the updated Docker container.
- **Live Verification:**
  - Vitest: `apps/extension/src/extension.test.ts` (**16/16**) + `tests/integration/extension-api.test.ts` (**5/5**).
  - Unpacked Chromium MV3 load (`verify-extension-live.mjs`): service worker booted (`extId`), `options.html` & `popup.html` rendered cleanly (`uiConsoleErrors: []`, `uiPageErrors: []`, `hasPasswordInput: false`), least-privilege `optional_host_permissions` blocked ungranted host fetch (`ungrantedBlocked: true`).
  - Live Docker API flow: `/extension/connect` (`200`), PAT auth (`200`, `channel: "extension"`), save page (`201`), duplicate URL detection (`true`), delta sync (`200`, `changes: 1`), unscoped trash rejection (`403`), bad `javascript:` URL rejection (`400`), and PAT revocation (`200` -> immediate `401`).

---

## 3. Phase 6 — Full Regression & Live Docker Verification Results

| Verification Check                                                       | Result                        | Notes                                                                                                        |
| ------------------------------------------------------------------------ | ----------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `pnpm format:check`                                                      | **PASS**                      | 100% Prettier compliant                                                                                      |
| `pnpm audit:licenses`                                                    | **PASS (457/457)**            | 100% OSI-approved, AGPL-3.0-compatible; zero new paid or third-party dependencies added                      |
| `pnpm lint`                                                              | **PASS (0 errors/warnings)**  | All architectural boundary rules enforced                                                                    |
| `pnpm typecheck`                                                         | **PASS (12/12 + root)**       | Strict TypeScript across all packages & apps                                                                 |
| `pnpm test`                                                              | **PASS (24 files / 146/146)** | Unit + real PostgreSQL 17 integration suites (up from 132/132 prior audit)                                   |
| `pnpm verify:clean`                                                      | **PASS**                      | Clean DB migrate/seed, storage, zero-SMTP auth, sync/conflict, backup/restore                                |
| `pnpm build`                                                             | **PASS (12/12)**              | Next.js 16.5 Turbopack prod build (`Proxy`), standalone MCP bundle, Chrome & Firefox MV3 extension bundles   |
| Prod Docker Compose schema (`docker-compose.prod.yml` + mcp + proxy)     | **PASS**                      | `docker compose ... config -q` exited `0`                                                                    |
| Playwright E2E (isolated port `3105`)                                    | **PASS (11/11)**              | Includes Square UI reference views, auth, core CRUD/FTS, multi-device sync, and new `csp.spec.ts`            |
| Compiled `next start` Chromium CSP & 5-Locale Probe                      | **PASS**                      | Zero inline CSP violations, zero console errors, unique nonces, all 5 locales (`en`/`bn`/`es`/`fr`/`de`)     |
| In-place Docker upgrade (`docker compose --profile mcp up -d --build`)   | **PASS (3/3 healthy)**        | `0002_rate_limit_buckets.sql` auto-migrated; `resourcevault_pgdata`, `resourcevault_storage` & `.env` intact |
| Live Docker Adversarial Security Probes (`live-sec-probe.mjs`)           | **PASS (13/13)**              | Strict nonce CSP, CSRF, XSS URLs, SSRF (7 vectors + opt-out), attachment sandbox, MCP RO PAT + revocation    |
| Live Docker MCP PAT & Confirmation Probe (`live-mcp-pat-probe.mjs`)      | **PASS**                      | RO allow/deny, instant revocation `401`, unconfirmed `trash_resource` blocked (`CONFIRMATION_REQUIRED`)      |
| Live Docker Extension & Chromium MV3 Probe (`verify-extension-live.mjs`) | **PASS**                      | Unpacked Chromium MV3 + full Docker auth/save/duplicate/sync/unscoped-trash-`403`/revocation-`401`           |
| Live PostgreSQL `rate_limit_buckets` Table & Cleanup Verification        | **PASS**                      | Populated `12` live rows across policies and automatically cleaned expired buckets (`12 -> 10`)              |

---

## 4. Residual Risks & External Environment Limitations

All code-level and architectural blockers are resolved. The remaining items are **external operational / environment verifications** that cannot be executed locally on a single Windows workstation without external infrastructure or repository coordinates:

1. **Live External SMTP Relay Verification:** `SmtpEmailProvider` (`nodemailer`) is implemented and configuration-validated, while email verification and password reset flows were verified live using `ConsoleEmailProvider`. A live send through an external SMTP relay (TLS/STARTTLS, SPF/DKIM) has not yet been tested.
2. **Public Domain HTTPS / Caddy ACME TLS Termination:** `infrastructure/compose/docker-compose.prod.yml` and `infrastructure/docker/Caddyfile.example` pass schema validation, but live ACME certificate issuance, `Secure` session cookies over HTTPS, and `TRUST_PROXY=true` `X-Real-IP` header forwarding have not yet been verified behind a real public domain.
3. **GitHub Actions Linux CI Execution:** `.github/workflows/ci.yml` (`verify` + `docker-smoke`) has not yet been run on GitHub Actions Linux runners because `OWNER` repository placeholders are intentionally retained pending owner publication instructions.
4. **Manual Desktop Firefox Extension & Third-Party Desktop MCP GUI Client Smoke Tests:** Chromium unpacked MV3 installation, Firefox MV3 manifest/bundle security invariants, and official MCP SDK HTTP + stdio protocols are all verified; manual click-through inside desktop Firefox (`about:debugging`) and third-party AI desktop clients (Claude Desktop / Cursor / VS Code) remains recommended before store submission.
5. **Non-Blocking Operational Notes for Public Multi-Tenant Exposure:**
   - When deployed directly without a reverse proxy (`TRUST_PROXY=false`), Next.js App Router Web `Request` objects do not expose raw TCP `socket.remoteAddress`, so unauthenticated callers share the `"ip:direct"` bucket (authenticated callers are isolated by `userId`/`tokenId`). Public deployments **must** run behind Caddy/Nginx with `TRUST_PROXY=true` as configured in `docker-compose.prod.yml`.
   - Attachment uploads enforce magic-byte allowlisting, size caps, path-traversal sanitization, and `Content-Security-Policy: default-src 'none'; sandbox`, but do not include a built-in antivirus daemon (e.g., ClamAV) for untrusted public multi-tenant uploads.
   - `LOG_LEVEL` is validated in `@rv/config`, though centralized structured JSON logging across all route handlers remains a post-v1 observability enhancement.

---

## 5. Honest Final Release Verdict

### Verdict: **B. Public Beta** _(Production Candidate — Engineering Blockers Complete)_

**Justification:**

- ResourceVault has resolved **100% of the code, security, and architectural blockers** flagged by the independent security audit (`AUD-07`, `AUD-08`, `AUD-09`, `AUD-12`, plus the newly discovered `moveToTrash` PAT `resources:delete` scope gap), and passes all **146/146** Vitest tests, **11/11** Playwright E2E tests, **457/457** license checks, **12/12** builds, and **13/13** live Docker security & extension probes.
- It is ready today for **self-hosted personal and small-team production-candidate deployments** (including multi-replica PostgreSQL deployments behind Caddy/Nginx with encrypted off-site backups).
- Per strict release-engineering standards, we **do not automatically declare unconditional `C. Production Ready`** until the four external staging checks below are executed in a real target environment:
  1. Confirm `.github/workflows/ci.yml` passes cleanly on GitHub Actions Linux runners after replacing `OWNER` placeholders.
  2. Complete one live staging test of `docker-compose.prod.yml` (`--profile proxy`) on a public HTTPS domain verifying Caddy ACME TLS, `Secure` cookies, and `TRUST_PROXY=true` real client IP rate limiting.
  3. Send one real verification & password-reset email through a live external SMTP relay (`EMAIL_PROVIDER=smtp`).
  4. Perform a quick manual smoke test loading `apps/extension/dist/firefox` in desktop Firefox (`about:debugging`) and connecting one desktop MCP client.

Once those four external staging checks pass, ResourceVault can be promoted directly to **`C. Production Ready` (`v1.0.0`)** with no further architectural changes required.
