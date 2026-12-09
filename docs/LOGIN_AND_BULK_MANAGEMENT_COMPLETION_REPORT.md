# ResourceVault — Email/Username Login & Bulk Resource Management Completion Report

**Date:** 2026-12-07  
**Scope:** Module 1 (Email or Username Login), Module 2 (Select All & Bulk Delete Resources), Module 3 (Regression Testing, Live Docker Verification & Documentation)  
**Zero-Cost & Architecture Policy:** Zero new dependencies (`457/457` AGPL-3.0-compatible packages), zero paid APIs/services, existing PostgreSQL records and Docker volumes preserved in place, reference dark Square UI (`docs/design/reference-dashboard.png`) and strict nonce-based CSP intact.

---

## 1. Delivered Capabilities

### Module 1 — Login Using Email OR Username

- **Additive Database Schema & Migration**
  - `packages/database/src/schema/auth.ts`: Added nullable `username: text("username")` to `users`.
  - `packages/database/migrations/0003_user_username.sql` + `meta/_journal.json`: Adds `users.username` and case-insensitive unique partial index `uq_users_username_lower` (`ON users (lower(username)) WHERE username IS NOT NULL`). Existing accounts without usernames continue working uninterrupted and are never assigned fabricated handles.
- **Validation & Anti-Enumeration Authentication**
  - `packages/validation/src/profile.ts` & `packages/auth/src/identifier.ts`: Enforces normalized username rules (`3–30` chars, `[a-z0-9._-]`, no consecutive dots, reserved handles blocked) and unified identifier normalization (`trim().toLowerCase()`).
  - `signInWithIdentifier` resolves registered usernames (`lower(username)`) to `users.email` and delegates 100% of password verification (`scrypt`), session issuance, `rememberMe`, and `AUTH_REQUIRE_EMAIL_VERIFICATION` enforcement to Better Auth `sign-in/email`. Unknown usernames delegate using a deterministic synthetic non-existent email for timing parity and return an indistinguishable `401` (`"Invalid email, username, or password."`).
  - `apps/web/src/app/api/auth/sign-in/identifier/route.ts`: Rate-limited (`auth` PostgreSQL sliding-window policy) unified sign-in endpoint.
  - Better Auth `user.additionalFields.username` + `databaseHooks.user.create.before` enforce case-insensitive uniqueness on Sign Up (`409` on duplicate).
- **UI & Profile Integration**
  - `apps/web/src/components/auth/sign-in-form.tsx`: Replaced email-only input with combined **Email or Username** field (`Enter your email or username`, `autoComplete="username"`) posting to `/api/auth/sign-in/identifier`.
  - `apps/web/src/components/auth/sign-up-form.tsx` & `apps/web/src/components/profile/profile-settings-panel.tsx`: Added optional `Username` field on registration and `/profile` (`GET`/`PATCH /api/v1/profile` with `409` duplicate check & `audit_logs`).

### Module 2 — Select All & Bulk Delete Resources

- **Selection State & UI (Grid & List Views)**
  - `apps/web/src/components/dashboard/resource-selection.ts`: Pure selection state helpers supporting individual toggle, safe **displayed-page-only default Select All**, explicit paginated **`Select all X matching resources`** opt-in (with per-item `excludedIds`), and ID pruning on single-item mutations.
  - `apps/web/src/components/dashboard/resource-card.tsx` & `resource-list-row.tsx`: Added accessible multi-select checkboxes (`role="checkbox"`, `aria-checked`, `e.stopPropagation()` on click and Enter/Space) with subtle hover/focus reveal on cards and pinned visibility during active selection—preserving normal card clicks (detail drawer), favorites, tag clicks, and overflow menus.
  - `apps/web/src/components/dashboard/bulk-action-toolbar.tsx`: Contextual Square UI dark toolbar rendered **only** when `selectedCount > 0`, displaying selected count, `Select All on Page` / `Deselect All`, `Clear Selection`, `Delete Selected` (or `Delete Permanently` in Trash), and the paginated `"Select all X matching resources"` banner when `totalMatchingCount > displayedCount`.
  - `apps/web/src/components/dashboard/resource-vault-dashboard.tsx`: Wired section-header `Select All` (with indeterminate icon state), Grid ↔ List selection persistence, automatic selection reset on workspace/view/filter/search changes, and read-only suppression for `viewer` roles.
- **Confirmed Bulk Deletion & Backend Service**
  - `packages/validation/src/resources.ts`: Added `bulkDeleteResourcesSchema` enforcing `MAX_BULK_DELETE_IDS = 200` for explicit ID lists and `MAX_BULK_DELETE_MATCHING = 500` for filtered `selectAllMatching: true` requests.
  - `packages/api/src/resource-filters.ts`: Shared `buildResourceFilterWhereClause` helper used by both `SearchService.searchResources` and `ResourceService.bulkDelete` so filtered bulk deletions match dashboard filters identically.
  - `packages/api/src/resources.ts` (`ResourceService.bulkDelete`) & `apps/web/src/app/api/v1/workspaces/[wsId]/resources/bulk-delete/route.ts`:
    - Supports soft delete (`mode: "trash"`, preserving attachments on disk for restore) by default and permanent delete (`mode: "permanent"`, deleting orphaned attachment blobs after transaction commit) in Trash view.
    - Enforces `WorkspaceAuthorizationService` membership, rejects `viewer` and PATs without `resources:delete`, restricts `editor` permanent deletes to own resources, scopes every query strictly by `workspace_id`, deduplicates repeated IDs, reports missing/cross-workspace (`NOT_FOUND`) and unauthorized (`FORBIDDEN`) items safely in `failed[]` without leaking tenant existence, and writes transactional `sync_changes` and `audit_logs`.
  - `apps/web/src/components/dashboard/resource-dialogs.tsx`: Added `BulkDeleteConfirmDialog` (`Delete selected resources?` / permanent variant in Trash) with exact selected count, `Cancel`, in-flight button locking against duplicate submissions, and inline error reporting.
- **Internationalization**: Updated all 5 locale catalogs (`en`, `bn`, `es`, `fr`, `de`) with verified placeholder parity.

---

## 2. Verification Evidence

| Gate / Test Suite                                 | Result   | Details                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm format:check`                               | **PASS** | All workspace files formatted cleanly                                                                                                                                                                                                                                                                                                                                    |
| `pnpm audit:licenses`                             | **PASS** | `457/457` third-party packages OSI/AGPL-3.0-compatible (0 new deps)                                                                                                                                                                                                                                                                                                      |
| `pnpm lint`                                       | **PASS** | 0 errors, 0 warnings; all architectural boundary rules enforced                                                                                                                                                                                                                                                                                                          |
| `pnpm typecheck`                                  | **PASS** | Root + `12/12` packages green                                                                                                                                                                                                                                                                                                                                            |
| `pnpm test` (Vitest)                              | **PASS** | **29/29 files, 179/179 tests** (incl. `identifier-login.test.ts` 5/5, `resource-selection.test.ts` 4/4, `bulk-delete.test.ts` 5/5, `i18n.test.ts` 3/3)                                                                                                                                                                                                                   |
| `pnpm verify:clean`                               | **PASS** | Clean-env migration, storage, auth, sync, conflict & backup/restore verified                                                                                                                                                                                                                                                                                             |
| `pnpm build`                                      | **PASS** | `12/12` packages built (incl. `/api/auth/sign-in/identifier` & `/api/v1/workspaces/[wsId]/resources/bulk-delete`)                                                                                                                                                                                                                                                        |
| Playwright Chromium E2E (`port 3105`)             | **PASS** | **16/16 tests** (incl. `identifier-login.spec.ts`, `bulk-selection.spec.ts`, `bulk-delete.spec.ts`, `csp.spec.ts`, `dashboard.spec.ts`, `core-features.spec.ts`, `profile-and-obsidian.spec.ts`, `sync.spec.ts`, `health.spec.ts`)                                                                                                                                       |
| Live Docker Compose In-Place Upgrade              | **PASS** | `docker compose --profile mcp up -d --build web` — all 3 containers (`postgres`, `web`, `mcp`) `healthy`, `0003_user_username.sql` (`users.username` + `uq_users_username_lower`) auto-applied, existing volumes preserved                                                                                                                                               |
| Live Docker HTTP Probes (`http://127.0.0.1:3000`) | **PASS** | **17/17 assertions**: `/api/health/ready`, strict nonce CSP on `/sign-in`, sign-up with username, anti-enumeration `401`, uppercase username login, `429` auth rate limiting, uppercase email login into identical `userId`, unauthenticated `401` / empty `400` bulk-delete rejection, deduplicated bulk soft-delete (`trash`), and bulk permanent delete (`permanent`) |

---

## 3. Security Findings & Known Limitations

- **Anti-Enumeration**: Better Auth's built-in `username()` plugin was intentionally avoided because it exposes a public availability-check endpoint. Custom server-side resolution in `packages/auth/src/identifier.ts` avoids username enumeration while delegating all password verification and session management to Better Auth.
- **Production Rate Limiting**: Rapid consecutive login calls against `/api/auth/sign-in/identifier` are protected by both ResourceVault's PostgreSQL-backed sliding-window rate limiter and Better Auth's built-in `sign-in/email` limiter (`429` verified live in Docker).
- **Large Filtered Batches**: `selectAllMatching: true` is intentionally capped at `500` resources per request (`MAX_BULK_DELETE_MATCHING`) to bound transaction lock duration and prevent timeouts/DoS; when more than `500` items match, `truncated: true` is returned and the UI notifies the user so remaining items can be deleted in a follow-up batch.
- **Bulk Restore / Bulk Tagging**: Scoped strictly to bulk selection and bulk delete (Trash + Trash permanent delete) per this milestone; bulk restore or bulk tag assignment remain cleanly extensible future actions on `BulkActionToolbar`.
