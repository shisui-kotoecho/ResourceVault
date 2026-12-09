# ResourceVault — Technical Decisions (ADRs) & Risk Register

**Version:** 1.0 (Pre-Implementation Canonical Decisions)

---

## Part 1 — Architecture Decision Records (ADRs)

### ADR-001: Modular Monolith (`pnpm` + Turborepo) over Microservices

- **Context**: ResourceVault spans a Web UI, REST API, Auth, Storage, Search, Sync, MCP Server, and future Browser Extension while targeting effortless single-command self-hosting (`docker compose up`).
- **Decision**: Implement a modular monolith inside a `pnpm` + Turborepo monorepo with strictly enforced package boundaries (`@rv/types`, `@rv/validation`, `@rv/database`, `@rv/storage`, `@rv/auth`, `@rv/api`, `@rv/ui`, `@rv/mcp-core`).
- **Alternatives Considered**: Separate microservices per domain; single flat Next.js repo with no package boundaries.
- **Trade-offs**:
  - _Pros_: Simple 2-container self-hosting (App + PG), ACID database transactions across resources/tags/sync/audit, low latency, low RAM footprint, strong compile-time/ESLint boundaries.
  - _Cons_: Vertical scaling before horizontal web scaling; requires discipline (enforced via ESLint) to prevent boundary erosion.
- **Reversibility**: High—well-defined `@rv/api` services and `/api/v1/*` contracts allow extracting workers or services later if ever needed.

### ADR-002: PostgreSQL 17 Native FTS (`tsvector`) + `pg_trgm` over External Search Engines

- **Context**: Users need fast full-text and partial/fuzzy search across titles, descriptions, notes, URLs, domains, and tags without paid services or heavy operational overhead.
- **Decision**: Use native PostgreSQL weighted `tsvector` (`search_vector` maintained by trigger) + `websearch_to_tsquery('simple', ...)` combined with `pg_trgm` GIN indexes.
- **Alternatives Considered**: Meilisearch, Typesense, Elasticsearch/OpenSearch, SQLite FTS5.
- **Trade-offs**:
  - _Pros_: Zero extra containers, zero index-drift/sync bugs (transactional consistency with writes), zero additional memory footprint, rich SQL filtering combined with full-text ranking in one query.
  - _Cons_: Less out-of-the-box typo tolerance and faceted-count ergonomics than dedicated search engines at multi-million-row scale (mitigated by `pg_trgm` and indexed workspace scoping; easily fast past 50k–250k resources per workspace).
- **Reversibility**: High—search is encapsulated behind `SearchService` in `@rv/api`.

### ADR-003: Better Auth Core + Custom Drizzle Workspace RBAC & Scoped PATs

- **Context**: ResourceVault requires email/password auth, verification, password reset, session management, multi-user Personal/Team workspaces, fine-grained 4-role RBAC, and workspace-pinned scoped PATs (`rv_...`) shared across Web, MCP, and Extension.
- **Decision**: Use Better Auth (MIT, Drizzle adapter) for core authentication (`users`, `sessions`, `accounts`, `verifications`) and model `workspaces`, `workspace_members`, `workspace_invitations`, and `api_tokens` directly in Drizzle under our unified `AuthorizationService`.
- **Alternatives Considered**: Better Auth `organization` plugin exclusively; rolling custom password/session auth from scratch; NextAuth/Auth.js.
- **Trade-offs**:
  - _Pros_: Battle-tested session/password/CSRF/verification flows from Better Auth while retaining 100% deterministic control over our custom 4-role matrix, runtime `Role ∩ PAT-Scope` intersection, and audit attribution.
  - _Cons_: Small custom glue layer (signup hook to provision Personal Workspace + invite acceptance route) to maintain and test.
- **Reversibility**: Medium—core user IDs remain standard foreign keys, keeping auth decoupled from domain tables.

### ADR-004: HTTP-Only API Boundary for MCP Server (`apps/mcp`)

- **Context**: AI agents interact with user workspaces via MCP; direct database access risks bypassing permission checks, scope caps, rate limits, and audit logs.
- **Decision**: `packages/mcp-core` and `apps/mcp` communicate exclusively with `/api/v1/*` using Bearer PATs (`rv_...`), with ESLint/package rules forbidding any dependency on `@rv/database` or `@rv/api`.
- **Alternatives Considered**: Importing `@rv/api` directly inside `apps/mcp` with direct PostgreSQL credentials.
- **Trade-offs**:
  - _Pros_: Guarantees one security perimeter, works seamlessly for both local `stdio` MCP connecting to a remote self-hosted ResourceVault server and containerized Streamable HTTP deployments, zero DB credentials on developer laptops running desktop MCP clients.
  - _Cons_: Slight HTTP serialization overhead per tool call (negligible for agent workflows, < 5ms local).
- **Reversibility**: High.

### ADR-005: Server-Authoritative Sync + Optimistic Locking (`version`) + `sync_changes` Log

- **Context**: Multi-device users and team members edit resources across tabs and devices and must recover from temporary network drops without silently overwriting concurrent edits.
- **Decision**: Use UUIDv7 IDs, monotonic integer `version` with atomic `WHERE version = $expectedVersion` (`409 Conflict`), and a workspace-scoped `sync_changes` delta feed polled on focus/interval/reconnect.
- **Alternatives Considered**: Full local-first CRDT engine (Yjs/Automerge/ElectricSQL); naive Last-Write-Wins (LWW).
- **Trade-offs**:
  - _Pros_: Eliminates silent data loss (unlike LWW), straightforward to reason about and test, cleanly supports multi-user RBAC & server validation, and lays the exact ID/version/cursor primitives for a future offline mutation queue.
  - _Cons_: Does not support full offline write queues in v1 (unsaved edits remain safe in client state for retry on reconnect; offline browsing/queueing deferred cleanly to post-v1).
- **Reversibility**: High—additive evolution toward IndexedDB offline queue later without breaking schemas.

### ADR-006: Zero-Redis Rate Limiting (`RateLimiter` Interface: PostgreSQL Shared Store + In-Memory Fallback)

- **Context**: Auth endpoints, metadata fetching, uploads, and API routes require brute-force and abuse protection across single-node and multi-replica deployments without introducing Redis as a mandatory self-hosting container.
- **Decision**: Implement a pluggable `RateLimiter` interface in `@rv/api` backed by `PostgresSlidingWindowRateLimiter` (using the additive `rate_limit_buckets` table with a single atomic row-locked `INSERT ... ON CONFLICT DO UPDATE ... WHERE (...) RETURNING` sliding-window counter anchored to PostgreSQL's shared clock `now()`, plus automatic interval-throttled expired-row cleanup) whenever PostgreSQL is configured (`RATE_LIMIT_BACKEND=auto|postgres`), with `InMemorySlidingWindowRateLimiter` available for isolated unit tests, single-process mode (`RATE_LIMIT_BACKEND=memory`), and graceful degradation.
- **Database Failure Behavior (`RATE_LIMIT_DB_FAILURE_MODE`)**:
  - `fallback` (default): logs a structured warning and degrades to a process-local `InMemorySlidingWindowRateLimiter` so callers remain throttled locally without causing a complete service outage during transient DB blips.
  - `fail-closed`: rejects requests with HTTP `503 SERVICE_UNAVAILABLE` if PostgreSQL cannot be reached during a rate-limit check (recommended for strict high-security multi-tenant environments).
- **Alternatives Considered**: Mandatory Redis container; relying purely on reverse-proxy rate limiting.
- **Trade-offs**:
  - _Pros_: Zero extra infrastructure dependencies; atomic multi-instance consistency across replicas; survives container restarts; configurable per-policy limits (`RATE_LIMIT_*_MAX`, `RATE_LIMIT_WINDOW_MS`).
  - _Cons_: Adds one fast primary-key upsert per rate-limited request (mitigated by primary-key index and automatic expired-row pruning).
- **Reversibility**: High.

### ADR-007: Local Filesystem Storage Default + Self-Hosted Fonts & Direct SSRF-Safe Metadata Fetch

- **Context**: Strict zero-cost and air-gapped self-hosting policy forbids mandatory cloud object storage, external metadata APIs, or external font CDNs.
- **Decision**: Default to `LocalStorageProvider` (`/data/storage` volume) behind `StorageProvider`, bundle `@fontsource/inter` locally, and implement an optional SSRF-guarded direct HTTP metadata/favicon fetcher (disableable per user/env).
- **Alternatives Considered**: Requiring MinIO/S3 in Compose; relying on Google Fonts CDN or third-party OpenGraph APIs.
- **Trade-offs**:
  - _Pros_: True offline/air-gapped operation, zero recurring bills, zero third-party data leakage of private URLs.
  - _Cons_: Direct metadata fetching may be blocked by bot-protected sites (gracefully falls back to URL/domain + manual title entry); local disk backups require backing up both PG and `/data/storage` (automated via provided backup scripts).
- **Reversibility**: High.

### ADR-008: Strict Visual Reference Fidelity & Self-Contained Dark Theme Tokens

- **Context**: Section 3 mandates reproducing `docs/design/reference-dashboard.png` (Square UI dark inset-panel dashboard) rather than a generic admin template.
- **Decision**: Codify exact sampled hex tokens (`#171717` shell, `#0A0A0A` inset canvas, `#141414` card body, `#222222` preview zone, `#F42C37` favorite heart, `#FAFAFA` primary CTA, 7-tone translucent tags) in `packages/ui` matching `docs/design/design-specification.md`, using Tailwind CSS + Radix UI + shadcn/ui + Lucide.
- **Alternatives Considered**: Adopting an off-the-shelf dashboard starter or shipping light-first theme tokens.
- **Trade-offs**:
  - _Pros_: Pixel-faithful visual craft, zero visual drift across components, clean dark-first contrast.
  - _Cons_: Adding an optional light theme later requires defining a separate light token map without disturbing dark-mode tokens.
- **Reversibility**: High.

### ADR-009: Proposed Project License — `AGPL-3.0`

- **Context**: Long-term free, open-source, self-host-first platform with potential public cloud hosting.
- **Decision**: Propose GNU Affero General Public License v3.0 (`AGPL-3.0`) with automated CI license auditing ensuring all dependencies are AGPL-3.0 compatible (MIT, Apache-2.0, BSD, ISC, MPL-2.0, PostgreSQL).
- **Alternatives Considered**: MIT, Apache-2.0.
- **Trade-offs**:
  - _Pros_: Guarantees network/SaaS forks contribute improvements back to the open-source community.
  - _Cons_: Some enterprise contributors require CLA/DCO review before contributing to AGPL projects (manageable via clear `CONTRIBUTING.md`).
- **Reversibility**: Must be finalized by repository owner before accepting external contributions.

---

## Part 2 — Unresolved Risks & Mitigation Register

| ID       | Risk                                                                                         | Severity | Likelihood | Impact                                                                                                      | Planned Mitigation                                                                                                                                                                                                                                                              | Target Phase   |
| -------- | -------------------------------------------------------------------------------------------- | -------- | ---------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| **R-01** | **SSRF / DNS Rebinding in Direct URL Metadata Fetcher**                                      | High     | Medium     | Attacker tricks server into probing internal LAN/cloud metadata (`169.254.169.254`)                         | Resolve DNS first, validate all returned IPs against deny CIDRs, pin resolved IP on socket connect (prevents DNS rebinding!), re-validate every redirect (max 3), 5s timeout, 1 MiB cap, user/env kill-switch                                                                   | Phase 3 & 7    |
| **R-02** | **Stored XSS via Uploaded Files (SVG/HTML) or Malicious URLs/Markdown**                      | High     | Medium     | Session theft or script execution on app origin                                                             | Magic-byte validation rejecting HTML/JS/executables, `http:`/`https:` URL allowlist, `rehype-sanitize` Markdown, `CSP: default-src 'none'; sandbox` + `nosniff` + `Content-Disposition: attachment` on file serving (never inline SVG)                                          | Phase 2, 3 & 4 |
| **R-03** | **Cross-Tenant IDOR / Forgotten `workspace_id` Filter**                                      | Critical | Low–Med    | Exposure or mutation of another user's private resources                                                    | Mandatory `AuthorizationService.assertCan()` in every `@rv/api` service, repository helpers requiring `workspaceId` parameter, comprehensive automated cross-tenant IDOR integration suite across every endpoint                                                                | Phase 2 & 3    |
| **R-04** | **Node.js Version Skew (Local `v26.10.0` vs Docker LTS `node:22-alpine` / `24-alpine`)**     | Medium   | Medium     | Native dependency or runtime behavior differences between Windows dev and Linux Docker                      | Avoid native C++ addons where pure JS/TS suffices (`pg`, `drizzle-orm`, `better-auth`), run CI & Docker build tests on pinned Node LTS, document `engines` clearly                                                                                                              | Phase 1 & 7    |
| **R-05** | **Better Auth + Next.js App Router Version Compatibility**                                   | Medium   | Medium     | Breaking changes between Next.js/React major versions and Better Auth adapters                              | Pin tested compatible minor versions in `package.json` with lockfile, cover all auth flows (signup, verify, reset, sessions, CSRF) with integration + Playwright E2E tests                                                                                                      | Phase 2 & 4    |
| **R-06** | **Bot-Blocked Websites Failing Direct Metadata Fetch**                                       | Low      | High       | Some sites (Cloudflare-protected) return 403/429 to server metadata fetches                                 | Treat metadata fetch as best-effort optional helper; never block resource creation; gracefully fall back to clean domain title + manual input                                                                                                                                   | Phase 3 & 4    |
| **R-07** | **UI Visual Drift from `reference-dashboard.png` When Adding Richer ResourceVault Controls** | Medium   | Medium     | Extra features (workspace switcher, 17 types, sync status, bulk ops) could clutter the sleek Square UI look | Enforce `docs/design/design-specification.md`: keep extra controls tucked cleanly inside existing popovers (Workspace Switcher on brand button, Resource Type inside Filter popover, Sync status as subtle toolbar icon) and run visual screenshot comparisons                  | Phase 4 & 5    |
| **R-08** | **Orphaned Files on Disk After Failed Transactions or Crashes**                              | Low–Med  | Low        | Unreferenced blobs consuming `/data/storage` disk space                                                     | Delete DB row and blob in coordinated cleanup + provide idempotent `storage:gc` / orphan audit script in `infrastructure/scripts/`                                                                                                                                              | Phase 2 & 7    |
| **R-09** | **`sync_changes` Table Unbounded Growth Over Years**                                         | Low      | Medium     | Growing table size degrades delta queries on long-lived instances                                           | Indexed `(workspace_id, seq)` + configurable retention pruning job (e.g., 30 days) with clean `fullResyncRequired: true` fallback when client cursor is older than retention horizon                                                                                            | Phase 3 & 7    |
| **R-10** | **Desktop MCP Destructive Tool Misuse by AI Agents**                                         | High     | Medium     | Autonomous agent accidentally trashes or modifies resources                                                 | Default PAT creation wizard recommends least-privilege scopes (`resources:read`, `resources:write`), `trash_resource` requires separate `resources:delete` scope + MCP `destructiveHint: true` + explicit confirmation guard; permanent delete is NOT exposed to MCP by default | Phase 6        |
| **R-11** | **Firefox vs Chromium Manifest V3 API Differences**                                          | Medium   | Medium     | Background service worker vs event page & storage/auth quirks in Phase 8                                    | Defer extension until `/api/v1/*` stabilizes; use WebExtension standard polyfill (`webextension-polyfill` or WXT) and automated dual-target build checks                                                                                                                        | Phase 8        |
