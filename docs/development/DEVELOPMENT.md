# ResourceVault — Development Guide

Welcome to the ResourceVault engineering workflow! Before submitting code, please read [`AGENTS.md`](../../AGENTS.md) and [`CONTRIBUTING.md`](../../CONTRIBUTING.md).

---

## 1. Monorepo Architecture

ResourceVault is a **modular monolith** managed with `pnpm` workspaces and `Turborepo`:

```text
apps/
  web/              # Next.js 16 (App Router) dashboard + /api/* route handlers
  mcp/              # Official @modelcontextprotocol/sdk CLI (stdio) & Streamable HTTP server
  extension/        # Cross-browser Manifest V3 extension (Chromium + Firefox)

packages/
  types/            # Leaf package: shared DTOs, enums, permission scopes, API envelopes
  config/           # Shared tsconfig bases & Zod server/public environment validation
  validation/       # Shared Zod v4 validation schemas (URL safety, CRUD, sync, tokens)
  database/         # PostgreSQL 17 Drizzle schema, migrations, seed, db-init, PGlite test helper
  storage/          # StorageProvider interface & LocalStorageProvider (atomic writes + traversal guards)
  auth/             # Better Auth config, Console/SMTP EmailProvider, 4-role RBAC, SHA-256 PATs
  api/              # Modular application services (Resources, Collections, Tags, Search, Sync, Import/Export, Tokens)
  ui/               # Dark reference design tokens, Tailwind v4 & shadcn/ui / Radix / Lucide primitives
  mcp-core/         # HTTP-only MCP API client, 14 validated tools, destructive confirmation guards
```

### Enforced Architectural Boundaries (`eslint.config.mjs`)

1. `@rv/types` has **zero** internal `@rv/*` dependencies.
2. `@rv/validation` may depend only on `@rv/types`.
3. `@rv/mcp-core`, `apps/mcp`, and `apps/extension` **never** import `@rv/database`, `@rv/auth`, `@rv/storage`, `@rv/api`, `pg`, or `drizzle-orm` — they communicate exclusively over `/api/v1/*`.
4. `@rv/ui` and `apps/web/src/components/**` **never** import `@rv/database`, `@rv/storage`, `@rv/api`, `pg`, or `drizzle-orm`.
5. `apps/web/src/app/api/**` delegates all reads/writes through `@rv/api`, `@rv/auth`, and `@rv/validation` (never raw Drizzle/SQL).

---

## 2. Local Environment Setup

```bash
pnpm install
cp .env.example .env      # PowerShell: Copy-Item .env.example .env
```

### Database Options

- **Docker PostgreSQL 17 (closest to production)**:
  ```bash
  pnpm docker:db
  pnpm db:init            # Runs Drizzle migrations (0000 + 0001) + idempotent 17-type seed
  ```
- **Embedded PostgreSQL 17 (zero-Docker fallback in non-production)**:
  Unset `DATABASE_URL` in `.env` — `@rv/database` automatically boots an in-process PostgreSQL 17 instance (`@electric-sql/pglite` with `pg_trgm`), applies migrations, and seeds all 17 built-in resource types.

See [`docs/development/database-and-auth.md`](./database-and-auth.md) for detailed schema, trigger, migration, and local vs. SMTP email notes.

---

## 3. Standard Development Commands

| Command                                   | Purpose                                                                              |
| ----------------------------------------- | ------------------------------------------------------------------------------------ |
| `pnpm dev`                                | Start all development workspaces via Turborepo                                       |
| `pnpm dev:web`                            | Start Next.js web app only (`http://localhost:3000`)                                 |
| `pnpm dev:mcp`                            | Run MCP server via `tsx` (`--transport stdio` or `--transport http`)                 |
| `pnpm build`                              | Typecheck & build all 12 packages (Next.js standalone, MCP CLI, Chrome/Firefox ext)  |
| `pnpm build:extension`                    | Build Chromium (`dist/chrome`) and Firefox (`dist/firefox`) MV3 bundles              |
| `pnpm lint`                               | Run ESLint + architectural import-boundary checks                                    |
| `pnpm typecheck`                          | Run strict `tsc --noEmit` across root + all 12 workspace packages                    |
| `pnpm format` / `format:check`            | Format or verify Prettier formatting                                                 |
| `pnpm audit:licenses`                     | Verify 100% of installed third-party packages use AGPL-3.0-compatible licenses       |
| `pnpm test` / `test:watch`                | Run Vitest unit + real PostgreSQL 17 integration suites                              |
| `pnpm test:e2e`                           | Run Playwright Chromium E2E tests (run `pnpm exec playwright install chromium` once) |
| `pnpm verify:clean`                       | Clean-environment install, storage, auth, sync, conflict & backup/restore check      |
| `pnpm db:generate`                        | Generate forward-only Drizzle SQL migration from `packages/database/src/schema/`     |
| `pnpm db:migrate` / `db:seed` / `db:init` | Apply SQL migrations and idempotent 17-type seed                                     |
| `pnpm db:studio`                          | Launch Drizzle Studio database inspector                                             |

---

## 4. Testing Strategy

1. **Unit Tests (`packages/**/src/*.test.ts`, `apps/**/src/*.test.ts`)**: Fast Node tests for config validation, Zod schemas, `LocalStorageProvider`, health probes, `@rv/mcp-core` 14 tools + elicitation guards, and `@rv/extension` MV3 storage/sync/manifests.
2. **PostgreSQL 17 Integration Tests (`tests/integration/*.test.ts`)**: Isolated real PostgreSQL 17 databases (`createTestDatabase({ seed: true })`) verifying schema triggers, Better Auth & RBAC/PAT isolation, core CRUD + `409` optimistic concurrency + FTS + Import/Export, server-authoritative delta sync, live HTTP/stdio MCP server + `audit_logs`, and live HTTP Browser Extension + `audit_logs`.
3. **Playwright E2E Tests (`tests/e2e/*.spec.ts`)**: Real Chromium tests against live Next.js verifying unauthenticated redirects, desktop/tablet/mobile reference layout fidelity (`docs/design/DESIGN_SPEC.md`), full CRUD/search/import-export/persistence, strict multi-user browser-context isolation, and dual-session live sync + `409` conflict + offline recovery.

---

## 5. UI & Visual Fidelity Guidelines

- The dashboard reproduces [`docs/design/reference-dashboard.png`](../design/reference-dashboard.png) per [`docs/design/DESIGN_SPEC.md`](../design/DESIGN_SPEC.md).
- Static visual preview remains available at `http://localhost:3000/?demo=1` (supports `?demo=1&state=loading|empty|error`).
- Note Tailwind v4 in `apps/web/src/app/globals.css` requires `@source "../../../../packages/ui/src";` so utility classes inside `@rv/ui` compile cleanly.

---

## 6. Pre-PR Quality Checklist

Before opening a pull request, ensure every gate passes locally:

```bash
pnpm format:check
pnpm audit:licenses
pnpm lint
pnpm typecheck
pnpm test
pnpm verify:clean
pnpm build
pnpm test:e2e
```
