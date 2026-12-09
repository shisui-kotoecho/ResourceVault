# ResourceVault — Engineering & Agent Handbook

> **Read this file first** at the start of every engineering session or subagent/swarm task.

## 1. Mission & Non-Negotiable Constraints

ResourceVault is a **free, open-source (AGPL-3.0), self-host-first** resource management platform.

### Absolute Rules

1. **Zero-Cost Policy**: Every core dependency and capability must be free, open-source, and self-hostable. Never require paid APIs, AI models, managed DBs, managed auth, external metadata APIs, external storage, or paid email providers. Optional integrations must be disabled by default and replaceable.
2. **Strict UI Reference Fidelity**: The dashboard UI must closely reproduce `docs/design/reference-dashboard.png` per `docs/design/DESIGN_SPEC.md`. Never substitute a generic admin template or invent a replacement reference.
3. **Architectural Boundaries (Modular Monolith)**:
   - Web UI (`apps/web` client components) never imports `packages/database` or server-only secrets.
   - `apps/mcp` and `apps/extension` **never** connect to PostgreSQL directly; they communicate exclusively via the authenticated HTTP API (`/api/v1/*`).
   - All write/read mutations across Web, API, MCP, and Extension flow through `packages/api` Application Services + `packages/auth` permission checks + `packages/validation` Zod schemas.
4. **Security Invariants**:
   - Never trust client-supplied `userId` or `workspaceId`. Always derive identity from verified session/PAT and verify workspace membership + role via `AuthorizationService`.
   - Enforce ownership/workspace scoping on every single query.
   - Validate all URLs (`http:` / `https:` only), sanitize uploads (magic bytes, size limits, path-traversal checks, safe serving headers), and apply SSRF protections to outbound metadata fetches.
   - Record sensitive and mutating actions in `audit_logs`.
   - Never silently overwrite concurrent edits; enforce optimistic concurrency (`version`).
5. **Definition of Done**: No phase or feature is complete unless implemented, built, tested (unit/integration/E2E as applicable), security-reviewed, documented, and reflected in `docs/PROJECT_STATUS.md` against `docs/ACCEPTANCE_CRITERIA.md`.

## 2. Canonical Documentation Map

| Document                              | Purpose                                                                                                                             |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `docs/PRODUCT_SPEC.md`                | Product scope, zero-cost policy, personas, user stories, 17+ resource types, features, RBAC, sync, MCP, extension                   |
| `docs/ARCHITECTURE.md`                | Modular monolith boundaries, package DAG, 18-table PostgreSQL schema, FTS/trigram, auth, storage, sync, security, testing & release |
| `docs/ROADMAP.md`                     | Phased execution plan (Phases 0–8), Swarm slices, release & versioning strategy                                                     |
| `docs/TECH_DECISIONS.md`              | ADRs 001–009 with alternatives & trade-offs + Unresolved Risk Register (R-01–R-11)                                                  |
| `docs/ACCEPTANCE_CRITERIA.md`         | Cross-cutting & per-phase verifiable acceptance criteria and Definition of Done                                                     |
| `docs/PROJECT_STATUS.md`              | Live phase tracker, verified environment baseline, active risks, open owner decisions                                               |
| `docs/design/reference-dashboard.png` | Mandatory visual reference screenshot (Square UI dark bookmark dashboard)                                                           |
| `docs/design/DESIGN_SPEC.md`          | Pixel-faithful UI spec sampled from `reference-dashboard.png`                                                                       |

## 3. Technology Stack

- **Monorepo**: `pnpm` workspaces + Turborepo
- **Frontend**: Next.js (App Router), React, TypeScript, Tailwind CSS, shadcn/ui, Radix UI, Lucide icons
- **Backend**: Next.js server runtime, TypeScript, modular application services (`packages/api`), Zod
- **Database**: PostgreSQL 17, Drizzle ORM, Drizzle migrations, native PostgreSQL FTS (`tsvector`) + `pg_trgm`
- **Auth**: Better Auth (email/password, verification, password reset, sessions) + Workspace RBAC + scoped PATs (`rv_...`)
- **Storage**: `LocalStorageProvider` by default behind `StorageProvider` interface
- **MCP**: Official `@modelcontextprotocol/sdk` (`packages/mcp-core`, `apps/mcp`)
- **Testing**: Vitest (unit + PostgreSQL integration), Playwright (E2E)
- **Deployment**: Docker + Docker Compose with persistent DB and file volumes

## 4. Context & Swarm Coordination Discipline

- Read only files relevant to the current phase and slice.
- Do not rewrite stable packages outside your assigned scope.
- When delegating parallel work (e.g., Swarm workers), assign disjoint package/module ownership with explicit acceptance criteria and verify integration + tests before marking a phase complete.
- Update `docs/PROJECT_STATUS.md` at the close of every phase.

## 5. Standard Commands

- `pnpm install` — install all workspace dependencies
- `pnpm dev` / `pnpm dev:web` — start development workspace / Next.js app (`http://localhost:3000`)
- `pnpm build` — build all apps and packages via Turborepo
- `pnpm start` — start built Next.js production server
- `pnpm lint` — ESLint & architectural boundary checks
- `pnpm typecheck` — strict TypeScript checks across root & all packages
- `pnpm format` / `pnpm format:check` — Prettier formatting & verification
- `pnpm test` / `pnpm test:watch` — Vitest unit & integration tests
- `pnpm test:e2e` — Playwright end-to-end tests (`pnpm exec playwright install chromium` first)
- `pnpm db:generate` / `pnpm db:migrate` / `pnpm db:seed` / `pnpm db:push` / `pnpm db:studio` — Drizzle ORM database workflow
- `pnpm docker:db` / `pnpm docker:up` / `pnpm docker:down` — Docker Compose PostgreSQL & full stack lifecycle
