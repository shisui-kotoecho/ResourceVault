# Database, Migrations & Authentication Foundation

This document records the concrete database design decisions, PostgreSQL constraints, Drizzle migration workflow, seed process, and Better Auth + RBAC setup implemented in Phase 2 (`@rv/database` and `@rv/auth`).

---

## 1. Key Database Decisions

### 1.1 Stable Monotonic Identifiers (RFC 9562 UUIDv7)

- Every primary entity uses a zero-dependency **UUIDv7** generator (`packages/database/src/id.ts` -> `generateId()`), wired into both Drizzle `$defaultFn(generateId)` defaults and Better Auth's `advanced.database.generateId`.
- **Why UUIDv7 (`text` PKs)**: Time-ordered lexicographical sortability (reduces B-tree page splits compared to UUIDv4), globally stable IDs across multi-device sync and future offline creation, and seamless string ID compatibility with Better Auth.

### 1.2 Normalized 18-Table Relational Schema

JSONB is strictly restricted to open-ended metadata (`resources.metadata`, `workspaces.settings`, `resource_types.schema_hint`, `audit_logs.metadata`). All core relationships use normalized relational tables with foreign keys, composite primary keys, and unique/check constraints:

| Domain                   | Tables                                                                                                       | Key Constraints & Indexes                                                                                                                                                                               |
| ------------------------ | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Identity & Sessions**  | `users`, `sessions`, `accounts`, `verifications`, `user_settings`                                            | Unique `users.email`, unique `sessions.token`, `sessions.active_workspace_id` FK (`ON DELETE SET NULL`), unique `(provider_id, account_id)`, 1:1 `user_settings.user_id` PK                             |
| **Workspaces & Access**  | `workspaces`, `workspace_members`, `workspace_invitations`, `api_tokens`                                     | Unique `workspaces.slug`, `owner_id` FK (`ON DELETE RESTRICT`), unique `(workspace_id, user_id)`, `CHECK (role <> 'owner')` on invites, unique SHA-256 `token_hash` + `CHECK (cardinality(scopes) > 0)` |
| **Resources & Taxonomy** | `resource_types`, `resources`, `collections`, `resource_collections`, `tags`, `resource_tags`, `attachments` | System vs custom `resource_types` scope `CHECK` + partial unique indexes; `resources.version >= 1`; partial favorites index; composite PKs on M:N joins; non-negative `attachments.size_bytes`          |
| **Sync & Audit**         | `sync_changes`, `audit_logs`                                                                                 | Monotonic `BIGSERIAL` `sync_changes.seq` indexed by `(workspace_id, seq)`; append-only `audit_logs` indexed by `(workspace_id, created_at)` and `(actor_user_id, created_at)`                           |

### 1.3 PostgreSQL Full-Text Search, Trigrams & Cross-Workspace Integrity Triggers

Migration `0001_search_triggers_and_workspace_integrity.sql` installs:

1. **`pg_trgm` extension** + GIN trigram index `idx_resources_title_trgm_gin` on `resources.title`.
2. **Weighted `tsvector` trigger** (`trg_resources_search_vector`) automatically populating `resources.search_vector` (`A`: `title`, `B`: `description` + `content`, `C`: `domain` + `url`) + GIN index `idx_resources_search_vector_gin`.
3. **Defense-in-Depth Cross-Workspace Triggers** (enforced inside PostgreSQL in addition to application RBAC):
   - `trg_resource_collections_same_workspace` — blocks linking a resource and collection from different workspaces.
   - `trg_resource_tags_same_workspace` — blocks linking a resource and tag from different workspaces.
   - `trg_attachments_same_workspace` — enforces `attachments.workspace_id = resources.workspace_id`.
   - `trg_resources_type_workspace` — blocks assigning a custom resource type owned by a different workspace.

---

## 2. Migration & Seed Commands

### Initial Setup (Local PostgreSQL via Docker Compose)

```bash
# 1. Start PostgreSQL 17 container
pnpm docker:db

# 2. Apply all Drizzle SQL migrations (0000 + 0001)
pnpm db:migrate

# 3. Seed all 17 built-in system resource types (idempotent)
pnpm db:seed
```

### Authoring New Schema Changes

```bash
# Generate a new Drizzle SQL migration after editing packages/database/src/schema/*
pnpm --filter @rv/database exec drizzle-kit generate --name=<descriptive_change_name>

# Generate an empty custom SQL migration (for triggers, extensions, or manual DDL)
pnpm --filter @rv/database exec drizzle-kit generate --custom --name=<custom_change_name>

# Apply pending migrations
pnpm db:migrate

# Inspect tables interactively in Drizzle Studio
pnpm db:studio
```

> **Migration Safety Rule**: Never edit already-released migration SQL files; always append new forward-only migrations and verify them with `pnpm test`.

---

## 3. Authentication, Email Delivery & Authorization Model

### 3.1 Local Dev (Zero External Email) vs Production SMTP

- **Local Development Default**:
  - `EMAIL_PROVIDER=console` (`ConsoleEmailProvider`) prints verification and password-reset URLs directly to server logs with **zero external SMTP server**.
  - `AUTH_REQUIRE_EMAIL_VERIFICATION=false` lets local single-user self-hosters register and sign in immediately while still generating and logging verification links.
- **Multi-User / Production SMTP**:
  - Set `EMAIL_PROVIDER=smtp`, configure `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, and set `AUTH_REQUIRE_EMAIL_VERIFICATION=true`.
  - For local SMTP testing without an external provider, run `docker compose --profile dev-mail up -d postgres mailpit` (SMTP on `localhost:1025`, web inbox at `http://localhost:8025`).

### 3.2 Automatic Workspace Provisioning & User Isolation

- Better Auth's `databaseHooks.user.create.after` automatically creates a **Personal Workspace**, `owner` membership, default `user_settings`, and an `auth.user_registered` audit log record in a single database transaction.
- **Unified Actor Resolution** (`resolveActorFromHeaders` / `requireActorFromHeaders` in `@rv/auth`):
  - Resolves either a verified Better Auth HTTP-only session cookie OR a SHA-256-matched Personal Access Token (`Authorization: Bearer rv_live_...`).
  - Never trusts client-supplied `userId` headers or body parameters.
- **Deterministic RBAC & PAT Scope Intersection** (`WorkspaceAuthorizationService` & `ApiTokenService`):
  - Enforces the 4-role matrix (`owner`, `admin`, `editor`, `viewer`) across all workspace routes.
  - PATs are workspace-pinned (`tokenWorkspaceId`), capped at issuance by the creator's live role, and intersected at runtime (`EffectivePermissions = RolePermissions(liveRole) ∩ TokenScopes`) so downgrading a user's workspace role immediately limits existing PATs.

---

## 4. Test Harness Architecture

`packages/database/src/testing.ts` (`createTestDatabase()`) runs our exact Drizzle SQL migrations (`0000` + `0001`) and 17-type seed against:

- **Live PostgreSQL 17** via `pg` whenever `TEST_DATABASE_URL` is set (e.g., CI / Docker).
- **Embedded PostgreSQL 17** via Apache-2.0 `@electric-sql/pglite` (with `pg_trgm` enabled) automatically when running `pnpm test` locally without Docker, ensuring zero mocked SQL behavior.
