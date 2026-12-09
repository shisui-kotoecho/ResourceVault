# ResourceVault — Production Release Checklist

This checklist separates **completed engineering & security gates** from **operator deployment requirements**, **pre-v1.0 GA production blockers**, and **GitHub public release actions**.

---

## 1. Core Security & Verification Gates (Completed for Public Beta)

- [x] Zero-cost, self-host-first architecture verified (zero mandatory paid APIs, Redis, SaaS DBs, or SaaS auth).
- [x] Modular monolith architectural boundaries enforced by ESLint + `tests/integration/boundaries.test.ts` (zero direct DB access from Web client, MCP, or Browser Extension).
- [x] Automated tests passing after all audit fixes:
  - [x] `pnpm test` — **22/22 files, 132/132 tests**
  - [x] `pnpm test:e2e` (isolated) — **10/10 Playwright Chromium tests**
  - [x] `pnpm lint` — **0 errors**
  - [x] `pnpm typecheck` — **12/12 packages**
  - [x] `pnpm build` — **12/12 packages** (Web standalone, MCP CLI bundle, Chrome & Firefox extension bundles)
  - [x] `pnpm format:check` — **clean**
  - [x] `pnpm audit:licenses` — **457/457 AGPL-3.0-compatible packages**
  - [x] `pnpm verify:clean` — **clean install + backup/restore round-trip passed**
- [x] Live Docker Compose baseline verified (`postgres`, `web`, `mcp` running and healthy; persistent volumes preserved across restarts and in-place rebuilds).
- [x] Live adversarial security probes verified against running Docker containers:
  - [x] Unauthenticated `401` on `/api/v1/*` and `/mcp`
  - [x] Pre-auth `failedAuth` brute-force throttling + Better Auth & app-level `429` limits
  - [x] `X-Real-IP` / rightmost `X-Forwarded-For` anti-spoofing when `TRUST_PROXY=true`
  - [x] Cross-origin CSRF `403` defense on cookie-authenticated mutations
  - [x] Cross-workspace isolation `403` on resources, audit logs, members, and attachment downloads
  - [x] DNS-pinned SSRF blocking (`169.254.169.254`, `127.0.0.1`, decimal/hex IPv4, IPv4-mapped IPv6, internal `postgres:5432`, non-80/443 ports, redirects, and per-user opt-out)
  - [x] Magic-byte attachment validation (blocks spoofed HTML/SVG), pre-parse `413` DoS cap, filename traversal sanitization, sandboxed download CSP (`default-src 'none'; sandbox`), and post-delete orphan blob cleanup
  - [x] Safe Markdown sanitization (`rehype-sanitize`) and `javascript:`/`data:` URL rejection
  - [x] MCP DNS-rebinding `Origin` check (`403`), scoped PAT enforcement, instant revocation (`401`), and `CONFIRMATION_REQUIRED` guard
- [x] Non-root containers (`uid=1001`) + production Compose hardening (`no-new-privileges:true`, `cap_drop: [ALL]`).

---

## 2. Single-Node Self-Host Operator Checklist (Required Before Exposing to Network)

- [ ] Generate unique high-entropy secrets in `.env` (never reuse defaults or commit `.env`):
  - [ ] `AUTH_SECRET` (`openssl rand -hex 32`)
  - [ ] `POSTGRES_PASSWORD` (`openssl rand -base64 32`)
- [ ] Configure `APP_URL` and `NEXT_PUBLIC_APP_URL` with your public `https://` origin so `Secure` session cookies and CSRF origin validation work properly.
- [ ] Place ResourceVault behind a TLS-terminating reverse proxy (e.g., bundled Caddy via `docker-compose.prod.yml --profile proxy` or existing Nginx/Traefik) and set `TRUST_PROXY=true`.
- [ ] Verify the reverse proxy overwrites `X-Real-IP` and sets `X-Forwarded-For` from the real client TCP peer (see `infrastructure/docker/Caddyfile.example`).
- [ ] Keep PostgreSQL (`5432`) and MCP (`3100`) bound strictly to loopback or private WireGuard/Tailscale/VPN networks; never expose PostgreSQL publicly.
- [ ] Configure SMTP (`EMAIL_PROVIDER=smtp`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`) and `AUTH_REQUIRE_EMAIL_VERIFICATION=true` if opening registration to non-local users.
- [ ] Schedule automated backups (`infrastructure/scripts/backup.sh` or `backup.ps1`) **and encrypt output archives** (e.g., `age`, `gpg`, or `restic`) before copying to off-site storage.
- [ ] Run at least one test restore (`restore.sh` / `restore.ps1`) against a staging database to verify recovery procedures.

---

## 3. Blockers Required Before Upgrading Verdict to General Production GA (`v1.0.0`)

- [ ] **Shared Multi-Instance Rate Limiter (Zero-Redis):** Implement an additive PostgreSQL-backed `RateLimiter` (`UNLOGGED` table + atomic window upsert) so rate limits persist across restarts and remain enforced across multiple web/MCP replicas.
- [ ] **Strict Nonce-Based CSP:** Replace `'unsafe-inline'` in `script-src` (and minimize/eliminate in `style-src`) using per-request cryptographic nonces via Next.js `proxy.ts`.
- [ ] **Encrypted Backup Support:** Add optional built-in `age`/`gpg` encryption flags to `backup.sh` / `backup.ps1` and `restore.sh` / `restore.ps1`, documented in `docs/SELF_HOSTING.md`.
- [ ] **Live External Production Verification:**
  - [ ] End-to-end email verification and password reset delivery via a real SMTP relay.
  - [ ] Live HTTPS/ACME Caddy deployment on a real public domain with `Secure` cookies and HSTS verified.
  - [ ] Manual browser verification of Chrome & Firefox extension bundles loaded unpacked against an HTTPS server.
  - [ ] Live third-party MCP client testing (e.g., Claude Desktop, Cursor, or VS Code MCP client).
- [ ] **Operational Polish & Diagnostics:**
  - [ ] Wire `LOG_LEVEL` to a structured JSON logger with guaranteed secret redaction.
  - [ ] Map server-side `getServerEnv()` failures to HTTP `500 INTERNAL_ERROR` (not `400 VALIDATION_ERROR`).
  - [ ] Align CI Playwright `webServer` command with Next.js `output: "standalone"` (`node apps/web/.next/standalone/apps/web/server.js`) to eliminate the `next start` warning.
  - [ ] Finish externalizing remaining modal/toast copy across all 5 i18n locales (`en`, `es`, `de`, `fr`, `bn`).
  - [ ] If hosting an open public multi-tenant instance with arbitrary user uploads, add optional async malware scanning (e.g., self-hosted ClamAV) or restrict attachment MIME types further.

---

## 4. GitHub Public Release Checklist (Deferred Until Owner Approves)

- [ ] Obtain owner's GitHub username/organization and repository name.
- [ ] Replace all `OWNER` placeholders across `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `CHANGELOG.md`, `docs/*`, and `.github/*`.
- [ ] Confirm `LICENSE` (AGPL-3.0) copyright attribution and include third-party notices (especially `OFL-1.1` for `@fontsource/inter`, `CC-BY-4.0` if applicable, and `LGPL-3.0` / `Apache-2.0` compliance notice for `libvips`/`sharp` when publishing prebuilt Docker container images).
- [ ] Push to GitHub and verify `.github/workflows/ci.yml` passes all jobs (`lint`, `typecheck`, `test`, `audit:licenses`, `build`, `e2e`) on GitHub-hosted runners.
- [ ] Tag and publish initial **Public Beta** release (recommended: `v0.9.0-beta.1` or `v1.0.0-beta.1`) clearly documenting single-node beta readiness and the multi-replica GA roadmap above.
