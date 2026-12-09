# Contributing to ResourceVault

Thank you for contributing to **ResourceVault**! Please read [`AGENTS.md`](./AGENTS.md), [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md), and [`docs/development/DEVELOPMENT.md`](./docs/development/DEVELOPMENT.md) before opening a pull request.

## Core Principles

1. **Zero-Cost Policy**: Never introduce mandatory paid APIs, external AI keys, managed databases, or proprietary dependencies. Every dependency must use an OSI-approved license compatible with `AGPL-3.0-only` (verified automatically by `pnpm audit:licenses`).
2. **Modular Monolith Boundaries**: Preserve ESLint-enforced boundaries between Web UI, `/api/v1/*` route handlers, `@rv/api`, `@rv/auth`, `@rv/database`, `@rv/storage`, `@rv/mcp-core` / `apps/mcp`, and `apps/extension`.
3. **UI Reference Fidelity**: Dashboard UI changes must stay faithful to [`docs/design/DESIGN_SPEC.md`](./docs/design/DESIGN_SPEC.md) and [`docs/design/reference-dashboard.png`](./docs/design/reference-dashboard.png).
4. **Security First**: Derive identity server-side from verified sessions/PATs, enforce `WorkspaceAuthorizationService` on every query, validate URLs (`http:`/`https:` only), record mutations in `audit_logs`, and never silently overwrite concurrent edits (`expectedVersion`).
5. **Tests Required**: Include unit, PostgreSQL 17 integration, or Playwright E2E tests for every behavioral change.

## Local Workflow

```bash
pnpm install
cp .env.example .env
pnpm docker:db        # Or unset DATABASE_URL to use embedded PGlite locally
pnpm db:init
pnpm dev:web
```

## Commit & Pull Request Conventions

- Use **Conventional Commits** (`feat:`, `fix:`, `security:`, `docs:`, `refactor:`, `test:`, `chore:`).
- Keep PRs focused on a single concern or roadmap slice and update [`CHANGELOG.md`](./CHANGELOG.md) under `[Unreleased]` for user-visible changes.
- Before opening a pull request, run the full verification suite:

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

## Code of Conduct & Licensing

- All participants are expected to uphold [`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md).
- By submitting a contribution, you agree that your work will be licensed under the repository's **GNU Affero General Public License v3.0 (`AGPL-3.0-only`)** ([`LICENSE`](./LICENSE)).
