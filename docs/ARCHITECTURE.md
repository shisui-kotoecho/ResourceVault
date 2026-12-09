# ResourceVault — System Architecture

**Version:** 1.1 (Updated for `v0.1.0-alpha.1` Public Open-Source Preview)  
**Architectural Style:** Modular Monolith (`pnpm` workspaces + Turborepo — 12 workspace packages)

---

## 1. Architectural Principles & Module Boundaries

ResourceVault starts as a **modular monolith**—never premature microservices—so self-hosting requires only two containers (App + PostgreSQL) while maintaining strict, lint-enforced internal boundaries:

1. **UI Layer (`apps/web` client components, `packages/ui`)**: Presentation, client state, optimistic UI, sync polling, and keyboard accessibility. Never imports database schemas, server secrets, or storage adapters.
2. **HTTP Edge (`apps/web/src/app/api/**`)**: Thin route handlers responsible for auth resolution (`Actor`), CSRF/Origin checks, rate limiting, Zod request validation, invoking Application Services, and formatting standardized responses.
3. **Application Services (`packages/api`)**: Pure business logic orchestrating authorization, domain invariants, transactions, sync-change emission, audit logging, import/export, and SSRF-safe metadata fetching.
4. **Authentication & Authorization (`packages/auth`)**: Better Auth integration, PAT (`rv_...`) verification, `EmailProvider` abstraction, and deterministic RBAC + scope-intersection enforcement (`AuthorizationService`).
5. **Data Persistence & Search (`packages/database`)**: PostgreSQL 17 connection pool, normalized Drizzle ORM schema, SQL migrations, weighted `tsvector` FTS triggers, `pg_trgm` indexes, and repository queries.
6. **File Storage (`packages/storage`)**: `StorageProvider` interface, `LocalStorageProvider` default, magic-byte validation, size-capped streaming, and canonical path-traversal guards.
7. **MCP Server (`packages/mcp-core`, `apps/mcp`)**: Official `@modelcontextprotocol/sdk` adapter communicating **exclusively over authenticated HTTP** with `/api/v1/*`. Zero PostgreSQL or `@rv/database` imports.
8. **Browser Extension (`apps/extension`)**: Lightweight shared TypeScript Manifest V3 client targeting Chromium (`dist/chrome`) and Firefox (`dist/firefox`), communicating **exclusively over authenticated HTTP** with `/api/v1/*` (`X-RV-Client: extension`, zero passwords stored, `storage.local`-only scoped PATs, dynamic portless `optional_host_permissions`). Zero PostgreSQL or server-internal imports.

```mermaid
flowchart TB
    subgraph External["Client Surfaces (Untrusted Zone)"]
        WebUI["Web Dashboard (Next.js React Client)"]
        MCP["MCP Server (apps/mcp: stdio / Streamable HTTP)"]
        Ext["Browser Extension (apps/extension: Chrome & Firefox MV3)"]
    end

    subgraph Edge["HTTP & Security Perimeter (apps/web)"]
        BetterAuth["/api/auth/* (Better Auth + Origin/CSRF)"]
        RestAPI["/api/v1/* (Rate Limit + CSRF/Origin + Zod)"]
        FileServe["/api/v1/workspaces/:wsId/attachments/* (Sandboxed Serve)"]
    end

    subgraph AppCore["Modular Application Core (Trusted Server Zone)"]
        AuthPkg["@rv/auth (Actor Resolver + AuthorizationService + EmailProvider)"]
        ApiPkg["@rv/api (Resource, Collection, Tag, Search, Sync, Import/Export, Metadata, Workspace, Token, Audit)"]
    end

    subgraph Infra["Self-Hosted Infrastructure Adapters"]
        DB["@rv/database (PostgreSQL 17 + Drizzle + FTS/pg_trgm)"]
        Store["@rv/storage (LocalStorageProvider -> /data/storage)"]
        Fetch["SSRF-Guarded Outbound Fetcher (Optional Direct HTTP)"]
        Mail["ConsoleEmailProvider / SMTP (Nodemailer)"]
    end

    WebUI --> BetterAuth
    WebUI --> RestAPI
    WebUI --> FileServe
    MCP -- "HTTPS/HTTP + Bearer PAT (rv_...)" --> RestAPI
    Ext -- "HTTPS/HTTP + Bearer PAT / Session" --> RestAPI

    BetterAuth --> AuthPkg
    RestAPI --> AuthPkg
    RestAPI --> ApiPkg
    FileServe --> AuthPkg
    FileServe --> ApiPkg

    ApiPkg --> AuthPkg
    ApiPkg --> DB
    ApiPkg --> Store
    ApiPkg --> Fetch
    AuthPkg --> DB
    AuthPkg --> Mail
```

---

## 2. Monorepo Structure & Enforced Dependency DAG

```text
apps/
  web/                    # Next.js App Router UI + /api/auth/* + /api/v1/* + /api/health
  mcp/                    # Standalone MCP CLI (stdio) & optional Streamable HTTP server
  extension/              # Browser extension (Phase 8, Chromium + Firefox Manifest V3)

packages/
  types/                  # Shared DTOs, enums, RBAC permissions, sync & error envelopes
  config/                 # Shared tsconfig, eslint boundary rules, prettier, vitest, Zod env schema
  validation/             # Shared Zod schemas for all API, import/export, and MCP inputs
  database/               # Drizzle schema, SQL migrations, seed, FTS/trigram setup, PG client
  storage/                # StorageProvider interface, LocalStorageProvider, MIME/path safety
  auth/                   # Better Auth config, PAT hashing/verification, AuthorizationService, EmailProvider
  api/                    # Modular Application Services, RateLimiter, SSRF fetcher, AuditLogService
  mcp-core/               # Typed HTTP API client + MCP tool definitions, annotations, confirmation guards
  ui/                     # Reference-faithful dark design tokens, shadcn/ui, Radix, Lucide primitives

infrastructure/
  docker/                 # Multi-stage Dockerfiles (web, mcp) + non-root entrypoints
  compose/                # Dev (PG + optional Mailpit) and Prod (PG + App + volumes) Compose files
  scripts/                # Backup, restore, migration runner, license audit scripts

tests/
  integration/            # Vitest suites against real PostgreSQL + API + Storage + MCP
  e2e/                    # Playwright cross-browser & multi-session E2E suites
```

### Strict Acyclic Dependency Rules (Enforced by ESLint `no-restricted-imports` + Turborepo)

- `@rv/types`, `@rv/config` -> no internal workspace dependencies.
- `@rv/validation` -> `@rv/types`.
- `@rv/database`, `@rv/storage` -> `@rv/types`, `@rv/config`.
- `@rv/auth` -> `@rv/types`, `@rv/database`, `@rv/config`.
- `@rv/api` -> `@rv/types`, `@rv/validation`, `@rv/database`, `@rv/auth`, `@rv/storage`, `@rv/config`.
- `@rv/ui` -> `@rv/types`, `@rv/config` (never imports server/DB/auth-server packages).
- `@rv/mcp-core`, `apps/mcp`, `apps/extension` -> `@rv/types`, `@rv/validation`, `@rv/config` ONLY (forbidden from importing `@rv/database`, `@rv/auth`, `@rv/storage`, `@rv/api`).
- `apps/web` Client Components -> `@rv/ui`, `@rv/types`, `@rv/validation`, `@rv/auth/client` ONLY.
- `apps/web` Route Handlers -> `@rv/api`, `@rv/auth`, `@rv/validation`, `@rv/types`, `@rv/config` (never raw Drizzle table access).

---

## 3. Relational Data Model & Search Architecture (PostgreSQL 17 + Drizzle)

### 3.1 Entity-Relationship Overview

```mermaid
erDiagram
    users ||--o{ sessions : has
    users ||--o{ accounts : has
    users ||--|| user_settings : configures
    users ||--o{ workspace_members : joins
    workspaces ||--o{ workspace_members : contains
    workspaces ||--o{ workspace_invitations : issues
    workspaces ||--o{ api_tokens : scopes
    users ||--o{ api_tokens : owns
    workspaces ||--o{ resource_types : customizes
    workspaces ||--o{ resources : owns
    resource_types ||--o{ resources : types
    workspaces ||--o{ collections : organizes
    collections ||--o{ collections : nests
    resources ||--o{ resource_collections : in
    collections ||--o{ resource_collections : holds
    workspaces ||--o{ tags : defines
    resources ||--o{ resource_tags : tagged
    tags ||--o{ resource_tags : labels
    resources ||--o{ attachments : attaches
    workspaces ||--o{ sync_changes : sequences
    workspaces ||--o{ audit_logs : audits
```

### 3.2 Normalized Tables (No Single-JSON-Blob Anti-Pattern)

| Table                                            | Key Columns & Constraints                                                                                                                                                                                                                                                                                                                                             | Purpose                                                                |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `users`, `sessions`, `accounts`, `verifications` | Better Auth core Drizzle tables (`sessions.active_workspace_id` FK `workspaces.id`)                                                                                                                                                                                                                                                                                   | Identity, password hashes, sessions, email verification & reset tokens |
| `user_settings`                                  | `user_id` PK FK, `default_workspace_id`, `default_view_mode`, `default_sort`, `locale`, `fetch_metadata_enabled`, `updated_at`                                                                                                                                                                                                                                        | Per-user UI & behavior preferences                                     |
| `workspaces`                                     | `id` UUIDv7 PK, `name`, `slug` UNIQUE, `type` (`personal`/`team`), `owner_id` FK, `settings` JSONB, timestamps                                                                                                                                                                                                                                                        | Multi-tenant isolation unit                                            |
| `workspace_members`                              | `id` PK, `workspace_id` FK, `user_id` FK, `role` (`owner`/`admin`/`editor`/`viewer`), UNIQUE `(workspace_id, user_id)`                                                                                                                                                                                                                                                | Workspace membership & RBAC                                            |
| `workspace_invitations`                          | `id` PK, `workspace_id` FK, `email`, `role`, `invited_by_id`, `token_hash` UNIQUE, `expires_at`, `accepted_at`, `revoked_at`                                                                                                                                                                                                                                          | Secure time-limited workspace invites                                  |
| `api_tokens`                                     | `id` PK, `user_id` FK, `workspace_id` FK, `name`, `token_prefix`, `token_hash` UNIQUE (SHA-256), `scopes` text[], `channel_hint`, `last_used_at`, `expires_at`, `revoked_at`                                                                                                                                                                                          | Scoped PATs for MCP, Extension & API clients                           |
| `resource_types`                                 | `id` PK, `workspace_id` NULLABLE FK, `slug`, `label`, `icon`, `color`, `is_system`, `schema_hint` JSONB; partial unique indexes for system vs custom                                                                                                                                                                                                                  | 17 built-in types + custom workspace types                             |
| `resources`                                      | `id` UUIDv7 PK, `workspace_id` FK, `owner_id` FK, `updated_by_id` FK, `resource_type_id` FK, `title`, `url`, `normalized_url`, `domain`, `description`, `content`, `favicon_url`, `thumbnail_attachment_id`, `is_favorite`, `is_archived`, `archived_at`, `is_trashed`, `trashed_at`, `version` int DEFAULT 1, `metadata` JSONB, `search_vector` tsvector, timestamps | Core universal resource record                                         |
| `collections`                                    | `id` UUIDv7 PK, `workspace_id` FK, `parent_id` self-FK, `name`, `slug`, `description`, `icon`, `color`, `sort_order`, `created_by_id`, `version`, timestamps                                                                                                                                                                                                          | Nested / multi-assignable collections                                  |
| `resource_collections`                           | `resource_id` FK CASCADE, `collection_id` FK CASCADE, `added_by_id`, `added_at`, PK `(resource_id, collection_id)`                                                                                                                                                                                                                                                    | Normalized M:N resource-collection join                                |
| `tags`                                           | `id` UUIDv7 PK, `workspace_id` FK, `name`, `slug`, `color`, `created_by_id`, timestamps, UNIQUE `(workspace_id, slug)`                                                                                                                                                                                                                                                | Workspace-scoped colored tags                                          |
| `resource_tags`                                  | `resource_id` FK CASCADE, `tag_id` FK CASCADE, `added_at`, PK `(resource_id, tag_id)`                                                                                                                                                                                                                                                                                 | Normalized M:N resource-tag join                                       |
| `attachments`                                    | `id` UUIDv7 PK, `workspace_id` FK, `resource_id` FK CASCADE, `uploaded_by_id`, `storage_provider`, `storage_key` UNIQUE, `original_filename`, `mime_type`, `size_bytes`, `sha256`, `kind`, `created_at`                                                                                                                                                               | Uploaded files, PDFs, thumbnails, favicons                             |
| `sync_changes`                                   | `seq` BIGSERIAL PK, `workspace_id` FK, `entity_type`, `entity_id`, `operation` (`upsert`/`delete`), `entity_version`, `actor_id`, `occurred_at`                                                                                                                                                                                                                       | Monotonic workspace delta-sync log                                     |
| `audit_logs`                                     | `id` UUIDv7 PK, `workspace_id` FK nullable, `actor_user_id`, `actor_type` (`web`/`api_token`/`mcp`/`extension`/`system`), `api_token_id`, `action`, `entity_type`, `entity_id`, `ip_address`, `user_agent`, `metadata` JSONB, `created_at`                                                                                                                            | Append-only security & activity trail                                  |
| `rate_limit_buckets`                             | `bucket_key` PK, `window_start_ms` bigint, `expires_at_ms` bigint (indexed), `hit_count` int, `prev_window_count` int, `updated_at`                                                                                                                                                                                                                                   | Shared zero-Redis PostgreSQL atomic sliding-window rate-limit store    |

### 3.3 Full-Text & Trigram Search Architecture

- `pg_trgm` enabled via initial Drizzle SQL migration.
- PostgreSQL `BEFORE INSERT OR UPDATE` trigger updates `resources.search_vector`:
  - `A`: `title`
  - `B`: `description` + `content`
  - `C`: `domain` + `url`
- Queries combine `search_vector @@ websearch_to_tsquery('simple', $q)` (language-neutral, URL/code friendly, injection-proof) ranked by `ts_rank_cd` with `pg_trgm` substring/ILIKE matching across `title`, `domain`, and linked `tags.name`.
- Indexes: composite `(workspace_id, is_trashed, is_archived, updated_at DESC)`, partial favorites index `WHERE is_favorite = true AND is_trashed = false`, GIN on `search_vector`, GIN `gin_trgm_ops` on `title`, `(workspace_id, normalized_url)`, `(workspace_id, seq)` on `sync_changes`, and `(workspace_id, created_at DESC)` on `audit_logs`.

---

## 4. Authentication, RBAC & Multi-Workspace Architecture

### 4.1 Unified Server-Side `Actor` Resolution

Every authenticated request resolves to a server-verified `Actor`:

- **Session Path (Web UI)**: Validated Better Auth HTTP-only cookie (`SameSite=Lax`, `Secure` in prod) -> `authMethod = 'session'`, `channel = 'web'`.
- **PAT Path (MCP / Extension / API)**: `Authorization: Bearer rv_live_<token>` -> hashed with SHA-256 -> matched against `api_tokens` where `revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())` -> `authMethod = 'api_token'`, `tokenWorkspaceId = token.workspace_id`, `tokenScopes = token.scopes`, `channel = token.channel_hint`.

### 4.2 Deterministic Authorization Pipeline (`AuthorizationService`)

1. Reject unauthenticated requests with `401`.
2. Derive `userId` strictly from `Actor` (never from request body/params).
3. For PATs, pin `workspaceId` to `token.workspace_id` (mismatch -> `403`).
4. Load `workspace_members` row for `(workspaceId, actor.userId)`. Non-members receive `403` (or `404` on single-resource lookup to prevent ID enumeration).
5. Compute **Effective Permissions = RolePermissions(member.role) ∩ TokenScopes(actor.tokenScopes)**. If a user's workspace role is downgraded (e.g., `editor` -> `viewer`), existing PATs immediately lose write capability at runtime.
6. Every DB query predicates `workspace_id = $workspaceId`.

### 4.3 Email Delivery & Local Mode

- `EmailProvider` interface with:
  - `ConsoleEmailProvider` (`EMAIL_PROVIDER=console`): zero-SMTP default for local dev & single-user self-hosting (prints verification/reset/invite links to server logs).
  - `SmtpEmailProvider` (`EMAIL_PROVIDER=smtp`): standard `nodemailer` SMTP transport (tested locally with optional `--profile dev-mail` Mailpit container).
- `AUTH_REQUIRE_EMAIL_VERIFICATION` defaults to `false` only when explicitly configured for local single-user zero-SMTP setups and is documented as `true` for public/multi-user production deployments.

---

## 5. Synchronization Architecture

- **Server-Authoritative Design**: PostgreSQL is the single source of truth; clients keep an explicit sync state machine (`synced` | `syncing` | `offline` | `error` | `conflict`).
- **Optimistic Concurrency**: Every resource/collection mutation carries `expectedVersion`. The DB executes `UPDATE ... SET version = version + 1 WHERE id = $id AND workspace_id = $wsId AND version = $expectedVersion`. Zero updated rows when the entity exists triggers HTTP `409 Conflict` returning `{ code: 'VERSION_CONFLICT', currentEntity, expectedVersion, actualVersion }`.
- **Incremental Delta Sync**: `GET /api/v1/workspaces/:wsId/sync/changes?since=<seq>&limit=200` returns ordered changes from `sync_changes` plus current entity snapshots (or delete tombstones) and `latestSeq`. Clients poll gently when visible, on window focus, and immediately on network reconnect, falling back to full refresh if `fullResyncRequired: true`.
- **Future Offline Readiness**: Client-generated or server-assigned UUIDv7 IDs, version tokens, and `sync_changes` cursors provide the exact foundation needed for a later IndexedDB offline mutation queue without adding premature CRDT complexity now.

---

## 6. Storage & Upload Pipeline (`packages/storage`)

- **`StorageProvider` Interface**: `put`, `get`, `delete`, `exists` with `LocalStorageProvider` writing to `STORAGE_LOCAL_PATH` (`/data/storage`). Future S3-compatible self-hosted adapters drop in behind the same interface.
- **5-Layer Upload Safety**:
  1. Streamed byte limit enforcement (`UPLOAD_MAX_FILE_BYTES`, default 25 MiB; thumbnails 5 MiB).
  2. Magic-byte signature sniffing (never trusting client MIME header or filename extension); executable and active script types (`.html`, `.htm`, `.js`, `.exe`, `.sh`) blocked.
  3. Server-generated keys (`<workspaceId>/<YYYY>/<MM>/<uuidv7>.<safeExt>`); user filenames stored strictly as sanitized metadata.
  4. Canonical `path.resolve` containment assertion (`resolved.startsWith(root + path.sep)`) blocking `..`, null bytes, and symlink escapes.
  5. Authenticated serving route sets `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Cache-Control: private, max-age=3600`, and `Content-Disposition: attachment` (inline allowed only for safe raster images and PDF under sandbox CSP—never inline SVG).

### 6.1 User Avatar Storage & Security (`UserProfileService` + `/api/v1/profile/avatar`)

- **Private Key Layout**: Uploaded avatars are stored exclusively via `StorageProvider` (`LocalStorageProvider` by default) under `users/<userId>/avatars/<32-hex-random>.<ext>`. Client filenames are never used in storage keys, and internal filesystem paths are never returned in API payloads.
- **3-Layer Image Validation (`inspectAvatarImageMagicBytes`)**: Rejects empty files, payloads exceeding `UPLOAD_MAX_AVATAR_BYTES` (default `2 MiB`, HTTP `413 PAYLOAD_TOO_LARGE`), non-allowlisted extensions/MIME types (strictly `image/jpeg`, `image/png`, `image/webp`; SVG and executables blocked), magic-byte mismatches, and header polyglots containing embedded active markup (`<script`, `<svg`, etc.).
- **Lifecycle Cleanup**: Replacing an avatar, switching to one of the 12 self-hosted built-in presets (`preset:<id>`), or removing an avatar immediately deletes the prior storage object (best-effort cleanup; DB failures roll back orphaned uploads).
- **Ownership & Hardened Serving**: Profile mutations (`PATCH /api/v1/profile`, `POST`/`DELETE /api/v1/profile/avatar`, `POST /api/v1/profile/email`) enforce verified browser session auth (`assertSessionActor` — PATs receive `403 FORBIDDEN`), same-origin CSRF checks, rate limiting, and `audit_logs`. `GET /api/v1/profile/avatar` serves only the authenticated caller's own avatar (`404` otherwise) with `Content-Security-Policy: default-src 'none'; sandbox`, `X-Content-Type-Options: nosniff`, `Cross-Origin-Resource-Policy: same-origin`, and `Cache-Control: private, max-age=3600` (cache-busted via `?v=<16-hex>`).

### 6.2 Markdown & Obsidian Vault Import Pipeline (`markdown-obsidian-parser.ts` + `ImportExportService`)

- **Zero-Dependency Extraction**: Pure TypeScript YAML frontmatter/Obsidian parser plus Node `node:zlib` PKZIP reader supporting single `.md`, multi-file/folder multipart (`files` + `relativePaths`), and `.zip` vault archives. Enforces ZIP Slip/path-traversal rejection (`..`, Windows `..\`, `/abs`, drive letters, NUL bytes), ZIP bomb caps (25 MiB compressed, 40 MiB extracted, 512 KiB per note, 10 MiB per attachment, 2,000 notes, 500 attachments, bounded `inflateRawSync({ maxOutputLength })`), and UTF-8/binary checks.
- **Wikilink Resolution & Referenced Attachments**: Resolves internal `[[wikilinks]]`/`![[embeds]]`/aliases to workspace `targetResourceId` values while preserving unresolved links untouched. Ingests referenced attachments through `inspectFileMagicBytes` + `LocalStorageProvider` with SHA-256 deduplication per `(workspaceId, resourceId, sha256)`, rewrites resolved links in note Markdown to `/api/v1/workspaces/:wsId/attachments/:attId/download(?inline=1)`, and renders them safely through `SafeMarkdown`'s strict `rehype-sanitize` + same-origin attachment URL allowlist.

### 6.3 Unified Email/Username Login & Bulk Resource Deletion

- **Unified Identifier Login (`packages/auth/src/identifier.ts` + `POST /api/auth/sign-in/identifier`)**: Adds additive nullable `users.username` with a case-insensitive partial unique index (`uq_users_username_lower` in `0003_user_username.sql`), preserving existing username-less accounts without fabricating handles. Normalizes identifiers (`trim().toLowerCase()`), resolves registered usernames to `users.email`, delegates 100% of password hashing (`scrypt`), session issuance, and email-verification enforcement to Better Auth `sign-in/email`, uses a synthetic non-existent email on unknown usernames for timing parity, and returns a single indistinguishable `401 INVALID_CREDENTIALS` response under PostgreSQL-backed rate limiting.
- **Transactional Bulk Delete (`ResourceService.bulkDelete` + `POST /api/v1/workspaces/:wsId/resources/bulk-delete`)**: Validates explicit UUID batches (`1..200`, deduplicated) or explicit `selectAllMatching: true` filtered batches (reusing shared `buildResourceFilterWhereClause` from `packages/api/src/resource-filters.ts`, bounded to `500` items with `excludedIds`). Enforces `WorkspaceAuthorizationService` membership, rejects `viewer` and PATs missing `resources:delete`, scopes all queries strictly by `workspace_id` (reporting cross-workspace or missing IDs safely in `failed[]` as `NOT_FOUND` and unauthorized Editor permanent deletes as `FORBIDDEN`), writes `sync_changes` + `audit_logs` transactionally, and deletes orphaned local attachment blobs after commit only for `mode: "permanent"`.

---

## 7. API, MCP & Extension Integration Architecture

### 7.1 Versioned REST API (`/api/v1/*`)

- Envelopes: `{ data, meta?: { nextCursor?, totalCount?, latestSyncSeq? } }` and `{ error: { code, message, details?, requestId } }`.
- Endpoint groups: `/api/health`, `/api/auth/*`, `/api/v1/me*`, `/api/v1/profile*` (`/profile`, `/profile/avatar`, `/profile/email`), `/api/v1/settings`, `/api/v1/workspaces*` (members, invitations, tokens, resource-types, stats, resources, bulk, favorite/archive/trash/restore, empty-trash, metadata/fetch, collections, tags, attachments, sync/changes, import, export, audit-logs).

### 7.2 MCP Server (`packages/mcp-core` + `apps/mcp`)

- Official `@modelcontextprotocol/sdk` TypeScript server.
- Communicates solely via `ResourceVaultHttpClient` -> `/api/v1/*` with `Authorization: Bearer <RV_API_TOKEN>` and `X-RV-Client: mcp`.
- Supports `stdio` (desktop/IDE clients) and optional `streamable-http` (with strict `Origin` header validation against DNS rebinding and mandatory Bearer auth on every request).
- Declares MCP tool annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`) and requires explicit confirmation (MCP elicitation where supported + explicit `confirm: true` guard) on destructive operations.

---

## 8. Security Boundaries & Threat Controls

| Trust Boundary                                | Threats                                                  | Enforced Controls                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------------------------- | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Browser -> Web API**                        | XSS, CSRF, Session Hijack, Brute Force                   | Per-request cryptographic nonce CSP (`apps/web/src/proxy.ts` + `CspNonceBridge`: `script-src 'self' 'nonce-...' 'strict-dynamic'`, `style-src 'self' 'nonce-...'`, zero `'unsafe-inline'` & zero `'unsafe-eval'` in production; dev-only `'unsafe-eval'`/`'unsafe-inline'` styles for Turbopack Fast Refresh), `default-src 'none'` on JSON APIs, `default-src 'none'; sandbox` on exports & downloads, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, `COOP`, React escaping, `rehype-sanitize` Markdown, `http:`/`https:` URL allowlist, `HttpOnly`/`SameSite=Lax`/`Secure` cookies, Origin/CSRF check on mutations, and PostgreSQL-backed zero-Redis sliding-window `RateLimiter` |
| **API -> Multi-Tenant Data**                  | IDOR, Privilege Escalation, SQLi                         | Server-derived `Actor`, `AuthorizationService` role ∩ PAT-scope check, mandatory `workspace_id` predicate, `404` on cross-tenant lookups, 100% parameterized Drizzle queries + `websearch_to_tsquery`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **API -> Outbound Internet (Metadata Fetch)** | SSRF, Cloud Metadata Leak, DoS                           | Pre-connect DNS resolution blocking loopback (`127/8`, `::1`), RFC1918 (`10/8`, `172.16/12`, `192.168/16`), link-local/metadata (`169.254/16`, `fe80::/10`), ULA (`fc00::/7`); re-checked on every redirect (max 3); 5s timeout; 1 MiB body cap; user/env disable toggle                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **API -> Local Filesystem**                   | Path Traversal, Stored XSS via Uploads, Disk Exhaustion  | Server-generated UUID keys, canonical root check, magic-byte inspection, streamed byte caps, sandboxed serving headers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **MCP / Extension -> API**                    | Unauthenticated Access, Scope Creep, Unintended Deletion | Mandatory PAT (`rv_...`, 256-bit random, SHA-256 hashed), workspace-pinned token, runtime role intersection, destructive confirmation guard, `audit_logs` with `actor_type`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **Container / Host Runtime**                  | Secret Leak, Container Breakout                          | Zod-validated server env (`@rv/config`), zero `NEXT_PUBLIC_` secrets, non-root `node` Docker user, read-only rootfs where feasible + isolated `/data/storage` volume                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

---

## 9. Self-Hosting, Testing & Release Architecture

### 9.1 Self-Hosting Deployment Model

- `docker-compose.yml` defines `postgres:17-alpine` (`rv_pgdata` volume, health check) + `web` multi-stage standalone Next.js container (`rv_storage` mounted at `/data/storage`, non-root user, health check).
- Optional Compose profiles: `--profile mcp` (Streamable HTTP MCP container calling `http://web:3000`) and `--profile dev-mail` (Mailpit for local SMTP testing).
- Reverse-proxy friendly (`TRUST_PROXY=true`, `APP_URL=https://...`) behind Caddy/Nginx/Traefik.
- `infrastructure/scripts/backup.sh` and `restore.sh` snapshot PostgreSQL (`pg_dump`) + `/data/storage` atomically.

### 9.2 Testing Strategy

1. **Unit Tests (Vitest)**: Zod validation, URL normalizer, SSRF IP classifier, RBAC permission matrix, path-traversal validator, import/export parsers, MCP tool schemas & confirmation guards.
2. **Integration Tests (Vitest + Real PostgreSQL 17)**: Full service & `/api/v1/*` route coverage against isolated test DB—CRUD, FTS/trigram search, optimistic locking `409`, sync deltas, IDOR/cross-tenant denials, role matrix, PAT scope capping, magic-byte rejections, SSRF mocks, audit logs, and live HTTP MCP client tests.
3. **End-to-End Tests (Playwright)**: Auth flows, reference-dashboard layout verification, full CRUD/collection/tag/search/filter/sort/grid-list workflows, import/export, and dual-context multi-user sync + conflict + isolation scenarios.
4. **Static & Supply Chain Gates (CI)**: `tsc --noEmit`, ESLint architectural boundary rules, Playwright visual/layout checks, Docker build smoke test, and automated AGPL-3.0 dependency license audit.

### 9.3 Release Strategy

- **Versioning**: Semantic Versioning (`v0.x.y` during pre-1.0 milestones, `v1.0.0` upon completing Phase 7 hardening).
- **Changelog & Commits**: Conventional Commits driving `CHANGELOG.md` and GitHub Releases.
- **Artifacts**: Multi-arch (`linux/amd64`, `linux/arm64`) open-source container images (`web` and `mcp`), npm/tarball MCP CLI package, signed SHA-256 checksums, and forward-only Drizzle SQL migrations with documented upgrade & backup notes.
- **Security Releases**: Responsible disclosure per `SECURITY.md` with expedited patch releases and advisory notes.
