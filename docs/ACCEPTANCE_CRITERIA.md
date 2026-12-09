# ResourceVault — Acceptance Criteria & Verification Gates

**Version:** 1.0 (Pre-Implementation Canonical Acceptance Criteria)

No phase or feature may be marked complete unless **every applicable criterion below is implemented, verified by automated tests or reproducible evidence, and documented**.

---

## 1. Global Cross-Cutting Acceptance Criteria (Enforced Across All Phases)

### 1.1 Zero-Cost & Open-Source Policy

- [ ] Application builds, boots, and passes full test suites with **zero paid APIs, external AI keys, managed DBs, managed auth, external metadata APIs, or paid email providers**.
- [ ] Local development and single-user Docker self-hosting operate with zero external network dependencies (fonts bundled locally, local storage volume, console email mode).
- [ ] Automated CI license audit verifies 100% of production dependencies use OSI-approved, AGPL-3.0-compatible licenses.
- [ ] Any optional external integration (e.g., SMTP server) is disabled by default and replaceable via documented environment variables.

### 1.2 Architectural Boundary Integrity

- [ ] ESLint boundary check fails if `packages/mcp-core` or `apps/mcp` imports `@rv/database`, `@rv/auth`, `@rv/storage`, or `@rv/api`.
- [ ] ESLint boundary check fails if `apps/web` client components or `packages/ui` import `@rv/database`, `@rv/storage`, `@rv/api`, or server-only `@rv/auth` modules.
- [ ] `apps/web` API Route Handlers delegate all domain mutations/reads to `@rv/api` services and never query Drizzle tables directly.

### 1.3 Security Invariants

- [ ] Every protected endpoint rejects unauthenticated requests (`401`) and never trusts client-supplied `userId`.
- [ ] Every workspace resource query enforces `workspace_id` membership + role (`AuthorizationService`); cross-workspace access returns `403` (workspace routes) or `404` (single-entity lookups to avoid ID enumeration).
- [ ] PAT authentication pins `workspaceId` server-side and computes `EffectivePermissions = RolePermissions ∩ TokenScopes`.
- [ ] Non-HTTP(S) URLs (`javascript:`, `data:`, `vbscript:`, `file:`) are rejected at Zod validation and never rendered as clickable `href`s.
- [ ] Markdown note rendering sanitizes HTML (`rehype-sanitize`) with automated XSS payload regression tests.
- [ ] File uploads enforce streamed byte limits, magic-byte allowlist validation, server-generated UUID paths, canonical path-traversal checks, and sandboxed serving headers (`X-Content-Type-Options: nosniff`, `CSP: default-src 'none'; sandbox`, `Content-Disposition: attachment` for non-safe types, never inline SVG).
- [ ] Direct URL metadata fetcher blocks loopback, RFC1918, link-local (`169.254.169.254`), IPv6 ULA/link-local IPs, DNS-rebinding redirects, timeouts (>5s), and oversized bodies (>1 MiB).
- [ ] Auth, upload, metadata-fetch, and API/MCP endpoints enforce rate limiting without requiring Redis.
- [ ] All mutating and security-sensitive actions write append-only records to `audit_logs`.

### 1.4 Definition of Done (Every Phase)

- [ ] `pnpm typecheck`, `pnpm lint`, `pnpm build`, and all relevant unit/integration/E2E tests pass cleanly.
- [ ] No critical or high security issue remains unresolved.
- [ ] Documentation and `docs/PROJECT_STATUS.md` are updated with completed work and known limitations.

---

## 2. Phase-by-Phase Acceptance Criteria

### Phase 1 — Monorepo Foundation & Tooling

- [ ] `pnpm install`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, and `pnpm build` pass on a clean checkout.
- [ ] `packages/validation` unit tests verify valid/invalid payloads across all schemas, including strict `http:`/`https:` URL validation and max length enforcement.
- [ ] Intentional boundary-violation test confirms ESLint catches forbidden cross-package imports.
- [ ] `docker compose up -d postgres` starts a healthy PostgreSQL 17 container with persistent volume.
- [ ] Root OSS files (`LICENSE` AGPL-3.0, `README.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, GitHub templates, `.env.example`) are complete and consistent.

### Phase 2 — Database, Storage, Authentication & RBAC

- [ ] Drizzle migrations apply cleanly to an empty PostgreSQL 17 database and produce all 15 normalized tables, FTS trigger, `pg_trgm` extension, and indexes.
- [ ] Seed script inserts all 17 built-in system resource types idempotently (re-running causes zero errors or duplicates).
- [ ] `LocalStorageProvider` integration tests verify `put`/`get`/`delete`/`exists`, reject `../` path traversal, null bytes, oversized streams, and spoofed MIME extensions (e.g., HTML renamed to `.png`).
- [ ] Auth integration tests verify: user registration (auto-creates Personal Workspace with `owner` role), login, logout, email verification flow (`ConsoleEmailProvider` & SMTP), password reset, session listing & revocation.
- [ ] RBAC & PAT tests verify all 4 roles (`owner`, `admin`, `editor`, `viewer`) across permissions and prove that downgrading a user's workspace role immediately revokes write access on existing PATs.

### Phase 3 — Application Services & `/api/v1/*` REST API

- [ ] Full resource lifecycle works end-to-end via HTTP API: create (all 17+ types), read, update, favorite/unfavorite, archive/unarchive, trash, restore, permanent delete, empty trash, and bulk operations.
- [ ] Collections (including nesting and M:N assignment) and Tags (normalized slug uniqueness, inline creation, rename/merge) pass CRUD and count accuracy tests.
- [ ] `SearchService` returns ranked PostgreSQL FTS + `pg_trgm` results combined with filters (`view`, `resourceType`, `collection`, `tags` AND/OR, `domain`, date range), sorting (`updated`, `created`, `title`, `relevance`), and cursor pagination.
- [ ] Optimistic concurrency test: concurrent `PATCH` with stale `expectedVersion` returns HTTP `409 Conflict` with current server entity and never overwrites newer changes.
- [ ] Delta sync test: mutations append ordered entries to `sync_changes`; `GET /sync/changes?since=<seq>` returns accurate deltas and flags `fullResyncRequired` when cursor is out of range.
- [ ] Import/Export integration tests verify Netscape HTML bookmarks, ResourceVault JSON, and CSV round-trips including dry-run preview and duplicate policies (`skip`, `update`, `create_duplicate`).
- [ ] Security integration suite proves cross-tenant IDOR protection on every route, SSRF blocking on metadata fetch, CSRF/Origin enforcement on cookie mutations, rate-limit `429` responses, and `audit_logs` capture.

### Phase 4 — Reference-Faithful Web Dashboard UI

- [ ] Visual review against [`docs/design/reference-dashboard.png`](./design/reference-dashboard.png) and [`docs/design/DESIGN_SPEC.md`](./design/DESIGN_SPEC.md) confirms matching dark inset shell (`#171717` / `#0A0A0A`), `256px` left sidebar, top toolbar, 4-column stat cards, 4-column two-zone resource cards (`#222222` / `#141414`), crimson favorite heart (`#F42C37`), tinted tag pills, and `#FAFAFA` `+ Add Resource` CTA.
- [ ] Zero non-functional buttons or placeholder controls anywhere in the UI.
- [ ] Grid View and List View toggle seamlessly and persist preference.
- [ ] Add/Edit modal supports all 17+ resource types, URL metadata auto-fill (graceful when offline/blocked), Markdown notes, collections, tags, and file attachment upload/download.
- [ ] Loading skeletons, view-specific empty states, inline error recovery, toast feedback (with Undo on Archive/Trash), keyboard shortcuts (`⌘K`/`/`, `n`, `Esc`), WCAG 2.1 AA focus/ARIA checks, and responsive mobile/tablet drawer layout all verified.
- [ ] Playwright E2E suite passes full auth + dashboard CRUD + search/filter/sort + collections/tags + favorites/archive/trash/restore flows.

### Phase 5 — Multi-Device Sync UX, Workspaces, Settings, Import/Export & Audit UI

- [ ] Dual-session Playwright test: Session A creates/edits a resource -> Session B reflects changes automatically via delta sync without full page reload.
- [ ] Dual-session conflict test: Session A and Session B edit the same resource -> Session B receives `409` and displays the conflict resolution dialog (Load Latest / Keep Mine), never silently overwriting.
- [ ] Multi-user Playwright test: User A and User B cannot access each other's Personal Workspaces; Team Workspace invitations and `viewer` read-only enforcement work end-to-end.
- [ ] User Settings (profile, password, sessions, preferences, PAT create/copy-once/revoke), Workspace Settings (members, custom types, Audit Log viewer), and Import/Export UI pass E2E tests.

### Phase 6 — MCP Server (`packages/mcp-core` + `apps/mcp`)

- [ ] All 14 MCP tools execute cleanly via both `stdio` and `streamable-http` transports against `/api/v1/*`.
- [ ] Unauthenticated MCP requests are rejected (`401`).
- [ ] Read-only PAT cannot invoke any write/delete MCP tool (`403`).
- [ ] User A's PAT cannot read or mutate User B's workspace resources.
- [ ] Destructive tool (`trash_resource`) carries `destructiveHint: true` and refuses execution without explicit confirmation.
- [ ] Every MCP write action produces an `audit_logs` record with `actor_type = 'mcp'` and `api_token_id`.

### Phase 7 — Production Hardening, Self-Hosting Docker, i18n & CI/CD

- [ ] Clean `docker compose up -d` boots PostgreSQL + Web app with zero external services, passes `/api/health`, runs migrations, persists resources + uploaded files across `docker compose down && docker compose up -d`, and passes E2E smoke test.
- [ ] `backup.sh` and `restore.sh` successfully back up and restore a populated instance (DB + `/data/storage`) into a clean volume.
- [ ] All UI copy loads through externalized i18n message catalog (`en` complete).
- [ ] GitHub Actions CI passes typecheck, lint, unit, PG integration, Playwright E2E, Docker build, and AGPL-3.0 dependency license audit.

### Phase 8 — Cross-Browser Extension (`apps/extension`)

- [x] Shared Manifest V3 codebase builds cleanly for both Chromium and Firefox targets.
- [x] Users can configure any self-hosted server URL, sign in / authenticate with scoped token, save current page, save selected text, edit title/description/collection/tags/favorite, see duplicate-URL status, and sync with `/api/v1/*`.

### Phase 9 — User Profile & Avatar Management + Markdown & Obsidian Vault Import

- [x] Users can view/edit their display name, request verified email changes (email unchanged until verified), select from 12 self-hosted built-in avatars, and upload, replace, or delete custom `JPEG`/`PNG`/`WebP` avatars stored privately via `LocalStorageProvider`.
- [x] Invalid/spoofed images (`400`) and oversized images (`413`) are rejected with zero disk writes; replaced/deleted avatars are cleaned up on disk; `/api/v1/profile/avatar` streams only to the authenticated owner under `Content-Security-Policy: default-src 'none'; sandbox`, `X-Content-Type-Options: nosniff`, and `Cross-Origin-Resource-Policy: same-origin`; PATs and unauthenticated callers cannot mutate profile state.
- [x] `<UserAvatar />` renders consistently across the sidebar, top header, account menus, `/profile`, and `/settings` with zero inline `style="..."` violations under strict nonce CSP.
- [x] Users can import single `.md` files, multiple `.md` files, recursive Obsidian vault folders (`webkitdirectory`), and `.zip` vault archives with dry-run preview (file/note/attachment counts, folder structure, resolved/unresolved links, warnings) and upload progress.
- [x] Nested folders map to parent/child collections, YAML frontmatter (including unknown custom keys) and inline/nested `#tags` are preserved, resolved Obsidian `[[wikilinks]]`/`![[embeds]]`/aliases link to `targetResourceId` (clickable in `ResourceDetailDrawer`), and unresolved links remain intact without broken URLs.
- [x] Referenced attachments are validated via magic bytes, deduplicated via SHA-256 on re-import, rewritten to authenticated workspace download URLs rendered safely in `SafeMarkdown`, and isolated per workspace (`403` cross-user).
- [x] Duplicate policies (`skip`, `update`, `create_duplicate`), malformed Markdown recovery, partial import failure isolation, malicious ZIP path rejection (`../`, `..\`, `/abs`, drive letters, NUL bytes), and ZIP bomb protection (including spoofed uncompressed-size headers) all pass automated Vitest + Playwright E2E suites.
- [x] [`docs/guides/MARKDOWN_OBSIDIAN_IMPORT.md`](./guides/MARKDOWN_OBSIDIAN_IMPORT.md), `README.md`, `PRODUCT_SPEC.md`, `ARCHITECTURE.md`, `ROADMAP.md`, `ACCEPTANCE_CRITERIA.md`, and `PROJECT_STATUS.md` document import workflows, avatar storage/security, and known limitations accurately.

### Phase 10 — Email/Username Login & Bulk Resource Management

- [x] Users can authenticate into the exact same account using either their registered email address or registered username with the same password, with case normalization, zero duplicate accounts, and indistinguishable `401` errors on unknown email, unknown username, or wrong password.
- [x] Additive migration `0003_user_username.sql` adds nullable `users.username` and case-insensitive unique partial index `uq_users_username_lower`, preserving existing username-less users while allowing optional username entry on Sign Up and `/profile`.
- [x] Grid (`ResourceCard`) and List (`ResourceListRow`) items expose accessible multi-select checkboxes without breaking normal card clicks, favorites, tag filters, or overflow menus.
- [x] `Select All` defaults strictly to the currently displayed page, exposes an explicit paginated `"Select all X matching resources"` opt-in when `totalMatchingCount > displayedCount`, resets automatically on workspace/view/filter/search changes, and renders `BulkActionToolbar` only when `selectedCount > 0`.
- [x] `POST /api/v1/workspaces/:wsId/resources/bulk-delete` and `BulkDeleteConfirmDialog` confirm before deletion, support soft delete (`trash`) and Trash-view permanent delete (`permanent`) with refcount-safe local blob cleanup, enforce batch limits (`200` explicit / `500` matching), RBAC (`viewer` blocked, `editor` restricted to own items on permanent delete), PAT `resources:delete` scope, cross-workspace isolation, partial failure reporting, and transactional `sync_changes` + `audit_logs`.
