# ResourceVault — Engineering Roadmap & Release Strategy

**Version:** 1.1 (Updated for `v0.1.0-alpha.1` First Public Open-Source Preview)

---

## 1. Execution Governance

ResourceVault is built in **strict, verifiable phases**—never one uncontrolled sweep. Every implementation phase follows the 10-step workflow:

1. Read `AGENTS.md` and relevant phase specifications.
2. Confirm architecture & upstream phase dependencies.
3. Verify acceptance criteria in `docs/ACCEPTANCE_CRITERIA.md`.
4. Implement with strict modular boundaries (using disjoint package ownership if parallelized with Swarm).
5. Run automated unit, integration, and/or E2E tests.
6. Execute phase security review checklist.
7. Update documentation and `docs/PROJECT_STATUS.md`.
8. Report completed work and remaining limitations before advancing.

---

## 2. Phased Implementation Plan

### Phase 0 — Canonical Specification, Design Reference & Architecture _(Complete)_

- **Goal**: Establish complete, owner-approved product, design, architecture, technical decisions, acceptance criteria, and risk baselines before writing application code.
- **Deliverables**:
  - `AGENTS.md`
  - `docs/PRODUCT_SPEC.md`, `docs/ARCHITECTURE.md`, `docs/ROADMAP.md`, `docs/TECH_DECISIONS.md`, `docs/ACCEPTANCE_CRITERIA.md`, `docs/PROJECT_STATUS.md`
  - `docs/design/reference-dashboard.png` & `docs/design/DESIGN_SPEC.md`
- **Exit Gate**: Owner approves architecture review report and open decisions.

### Phase 1 — Monorepo Foundation, Tooling & Open-Source Governance Skeleton _(Complete)_

- **Dependencies**: Phase 0 sign-off.
- **Deliverables**:
  - Git init, `pnpm-workspace.yaml`, `turbo.json`, root `package.json`, `.gitignore`, `.env.example`
  - `packages/config` (TypeScript strict configs, ESLint with architectural boundary rules, Prettier, Vitest shared config, Zod server env validation)
  - `packages/types` (domain DTOs, enums, permission scopes, API envelope & error types, sync DTOs)
  - `packages/validation` (Zod schemas for resources, URLs, collections, tags, filters, sync, workspaces, tokens, import/export)
  - Dev `docker-compose.yml` (`postgres:17-alpine` + optional `--profile dev-mail` Mailpit) and base `Dockerfile`
  - Open-source root files: `LICENSE` (AGPL-3.0), `README.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, `.github/ISSUE_TEMPLATE/*`, `.github/PULL_REQUEST_TEMPLATE.md`
- **Target Release Milestone**: Internal baseline (`v0.1.0-alpha.0`).

### Phase 2 — Database Schema, Local Storage, Authentication & RBAC _(Complete)_

- **Dependencies**: Phase 1.
- **Deliverables**:
  - `packages/database`: Normalized Drizzle schema (all 18 tables), initial SQL migrations (`pg_trgm`, weighted `search_vector` trigger, composite/partial/GIN indexes), idempotent seed for 17 built-in resource types, test DB reset utility
  - `packages/storage`: `StorageProvider`, `LocalStorageProvider`, streamed size limits, magic-byte validator, canonical path-traversal guards
  - `packages/auth`: Better Auth setup (email/password, email verification, password reset, session listing/revocation), `ConsoleEmailProvider` + `SmtpEmailProvider`, signup hook provisioning Personal Workspace, `AuthorizationService` (4-role RBAC + runtime `Role ∩ PAT-Scope` intersection), PAT (`rv_...`) issuance/hashing/revocation
- **Swarm Parallelization Slices**: Worker A (`packages/database`) | Worker B (`packages/storage`) | Worker C (`packages/auth` after schema contract locks).
- **Target Release Milestone**: Internal auth/data core (`v0.1.0-alpha.1`).

### Phase 3 — Core Application Services & Versioned REST API (`/api/v1`) _(Core Complete; Attachments, Metadata Fetch & Rate Limiter Scheduled for Pre-1.0)_

- **Dependencies**: Phase 2.
- **Deliverables**:
  - `packages/api`:
    - `ResourceService` (CRUD, favorite, archive, trash, restore, permanent delete, empty trash, bulk ops, duplicate detection)
    - `CollectionService` & `TagService` (CRUD, nesting, counts, M:N linking, tag rename/merge)
    - `SearchService` (PostgreSQL weighted FTS + `pg_trgm`, combinable filters, sorting, cursor pagination, dashboard stats)
    - `AttachmentService` (upload, safe download metadata, coordinated blob deletion)
    - `MetadataService` (SSRF-protected direct HTTP metadata/favicon fetcher with DNS-pinning & opt-out)
    - `SyncService` (atomic optimistic locking `version` -> `409 Conflict`, `sync_changes` delta feed)
    - `ImportExportService` (Netscape HTML bookmarks, ResourceVault JSON, CSV — dry-run preview, duplicate strategy, export)
    - `WorkspaceService` (team workspace CRUD, invitations, role management, custom resource types)
    - `TokenService`, `UserSettingsService`, `AuditLogService`, `RateLimiter`
  - `apps/web` API routes: `/api/health`, `/api/auth/*`, full `/api/v1/*` with Origin/CSRF protection, rate limiting, and sandboxed attachment serving headers
- **Target Release Milestone**: Complete tested API (`v0.2.0-alpha`).

### Phase 4 — Reference-Faithful Web Dashboard UI (`packages/ui` + `apps/web`) _(Complete)_

- **Dependencies**: Phase 3 + `docs/design/DESIGN_SPEC.md`.
- **Deliverables**:
  - `packages/ui`: Exact dark surface/tag/stat tokens from `DESIGN_SPEC.md`, self-hosted `@fontsource/inter`, shadcn/ui + Radix + Lucide primitives
  - Auth UI: Sign In, Sign Up, Verify Email, Forgot/Reset Password
  - Dashboard UI closely matching `docs/design/reference-dashboard.png`:
    - `#171717` inset shell & `256px` collapsible left sidebar (workspace switcher, avatar menu, sidebar search `⌘K`, `COLLECTIONS`, colored `TAGS`, `Favorites`, `Archive`, `Trash`, footer pill)
    - `#0A0A0A` inset panel with Top Toolbar (sidebar toggle, view title, search, Grid/List toggle, Sort, Filter popover, `+ Add Resource` `#FAFAFA` CTA, sync & utility icons)
    - 4-column Statistics Cards (`Total Resources`, `Favorites`, `Collections`, `Tags Used`)
    - 4-column Resource Grid Cards (two-zone `#222222`/`#141414` split, centered icon tile / thumbnail, crimson heart `#F42C37`, overflow `...` menu, tags) + List View rows
    - Add/Edit Resource Modal (17+ types, URL metadata fetch, attachments, collections, tags, Markdown notes) & Resource Detail Slide-Over Drawer
    - Skeleton loaders, empty states, error recovery, toast undo, keyboard shortcuts, responsive tablet/mobile drawer
- **Target Release Milestone**: Functional self-hostable Web MVP (`v0.3.0-beta`).

### Phase 5 — Multi-Device Sync UX, Workspaces, Settings, Import/Export & Audit UI _(Phase 5A Live Sync & Import/Export Complete; Phase 5B Settings/Attachments/Metadata/Audit UI Next)_

- **Dependencies**: Phase 4.
- **Deliverables**:
  - Live client delta sync loop (`GET /sync/changes?since=`) on visibility/focus/reconnect, exponential backoff recovery, sync status indicator, and `409 Conflict` side-by-side resolution dialog
  - User Settings UI (profile, password, active sessions revocation, UI preferences, metadata-fetch toggle, PAT create/list/revoke)
  - Workspace Settings UI (create/switch team workspace, invite members, manage roles, custom resource types, searchable Audit Log viewer)
  - Import/Export UI wizard (HTML bookmarks, JSON, CSV preview & export downloads)
- **Target Release Milestone**: Full Multi-User & Multi-Device Beta (`v0.5.0-beta`).

### Phase 6 — MCP Server (`packages/mcp-core` + `apps/mcp`) _(Complete)_

- **Dependencies**: Phase 3 (API) & Phase 5 (PAT UI).
- **Deliverables**:
  - `packages/mcp-core`: Typed HTTP API client + all 14 MCP tools with Zod validation, MCP annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`), and confirmation guards for destructive actions
  - `apps/mcp`: Official `@modelcontextprotocol/sdk` server supporting `stdio` (CLI binary) and optional `streamable-http` (Origin-checked + Bearer PAT)
  - `docs/mcp/`: Setup guides for Antigravity, Claude Desktop, Cursor, and generic MCP clients + scope & security guide
- **Target Release Milestone**: AI-Agent Ready Beta (`v0.7.0-beta`).

### Phase 7 — Production Hardening, Self-Hosting Docker, i18n, CI/CD & `v1.0.0` Release _(In Progress — Docker, Backups, License Audit, CI/Release Workflows & Docs Complete; Rate Limiting, i18n & Full Settings/Attachments Remaining for `v1.0.0`)_

- **Dependencies**: Phases 4–6.
- **Deliverables**:
  - Multi-stage non-root production `Dockerfile`s (`web`, optional `mcp`), production `docker-compose.yml` with persistent volumes & health checks, `backup.sh` / `restore.sh` / `storage-gc` scripts
  - Full security audit pass (CSP, security headers, rate-limit tests, upload sandboxing, SSRF DNS-pinning tests, secret hygiene, automated AGPL-3.0 dependency license audit)
  - i18n foundation (externalized English locale catalog + contributor translation guide)
  - GitHub Actions CI/CD workflows (typecheck, lint, unit, PG integration, Playwright E2E, Docker build, license audit)
  - Complete documentation (`docs/development/`, `docs/deployment/`, `docs/security/`, `docs/community/`, `CHANGELOG.md`)
- **Target Release Milestone**: **Production Release `v1.0.0`**.

### Phase 8 — Cross-Browser Extension (`apps/extension`) _(Complete — `v0.1.0-alpha.1` Unpacked Chromium + Firefox MV3 Bundles Ready; Store Publishing Post-`v1.0.0`)_

- **Dependencies**: Stable `/api/v1/*` (`v1.0.0`).
- **Deliverables**:
  - Shared Manifest V3 codebase targeting Chromium-based browsers (Chrome, Edge, Brave, Arc) and Firefox
  - Configurable self-hosted/cloud server URL, sign-in / scoped token auth
  - Dark popup UI matching ResourceVault tokens: Save Current Page, context-menu Save Selected Text, edit title/description/type/collections/tags/favorite, duplicate-URL badge, sync with `/api/v1/*`
- **Target Release Milestone**: `v1.1.0` + Chrome Web Store / Firefox AMO open-source submission packages.

### Phase 9 — User Profile & Avatar Management + Markdown & Obsidian Vault Import _(Complete)_

- **Dependencies**: Phases 4, 5B, and 7 (strict nonce CSP, local storage, magic-byte validation, Better Auth).
- **Deliverables**:
  - Self-hosted User Profile & Avatar Management: `/profile` page, Settings Profile tab, display name editing, Better Auth verified email change, 12 self-hosted built-in SVG avatars, private local avatar upload/replace/delete (`JPEG`/`PNG`/`WebP`, 3-layer magic-byte validation, `413` size cap, old-file cleanup, owner-only sandboxed streaming), and consistent `<UserAvatar />` across sidebar, header, menus, and profile.
  - Full Markdown & Obsidian Vault Import: single `.md`, multi-file `.md`, recursive folder picker (`webkitdirectory`), and zero-dep `node:zlib` `.zip` archives; YAML frontmatter (unknown-key preservation), nested `#tags`, nested folder-to-collection mapping, internal `[[wikilink]]`/`![[embed]]` resolution + preserved unresolved links, referenced attachment ingestion with magic-byte validation & SHA-256 deduplication, dry-run preview & progress UI, `SafeMarkdown` same-origin attachment allowlist, clickable linked notes in `ResourceDetailDrawer`, and [`docs/guides/MARKDOWN_OBSIDIAN_IMPORT.md`](./guides/MARKDOWN_OBSIDIAN_IMPORT.md).
  - Automated backend (`profile.test.ts`, `markdown-obsidian-import.test.ts`, `safe-markdown.test.ts`) and Playwright E2E (`tests/e2e/profile-and-obsidian.spec.ts`) suites.

---

## 3. Release Strategy & Long-Term Maintenance

- **Versioning**: Strict Semantic Versioning (`MAJOR.MINOR.PATCH`). Breaking `/api/v1/*` contract changes require `/api/v2/*` with a deprecation window.
- **Commit & Changelog Discipline**: Conventional Commits (`feat:`, `fix:`, `security:`, `docs:`, `chore:`) automatically feeding `CHANGELOG.md` and GitHub Release notes.
- **Migration Safety**: Drizzle SQL migrations are strictly forward-only, tested against both fresh DBs and upgraded previous-release snapshots before tagging a release.
- **Distribution Channels (All Zero-Cost)**:
  - GitHub Releases with source tarballs & SHA-256 checksums
  - Open-source container registry images (`ghcr.io/OWNER/resourcevault-web` & `resourcevault-mcp`, `linux/amd64` + `linux/arm64`)
  - Optional npm publication for the standalone MCP CLI (`@resourcevault/mcp`)
- **Security Patch Policy**: Coordinated disclosure via `SECURITY.md`, expedited patch releases (`v1.x.y+1`) for High/Critical vulnerabilities, and transparent security advisories.
