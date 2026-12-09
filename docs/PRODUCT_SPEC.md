# ResourceVault — Product Specification

**Version:** 1.0 (Pre-Implementation Canonical Spec)  
**License (Proposed):** GNU Affero General Public License v3.0 (`AGPL-3.0`)  
**Visual Reference:** [`docs/design/reference-dashboard.png`](./design/reference-dashboard.png) & [`docs/design/DESIGN_SPEC.md`](./design/DESIGN_SPEC.md)

---

## 1. Product Vision & Scope

ResourceVault is a **free, open-source, self-host-first resource management platform** that allows individuals and teams to save, organize, search, manage, and synchronize any kind of digital resource from one fast, secure, dark-themed dashboard.

### 1.1 Product Scope

#### In Scope (Core Platform Releases `v0.1` – `v1.0`)

- **Web Application**: Full-featured Next.js dashboard closely reproducing `docs/design/reference-dashboard.png` on desktop with responsive tablet/mobile adaptation.
- **Universal Resource Management**: Full CRUD, Favorites, Archive, Trash/Restore/Permanent Delete, Bulk Operations, Attachments, Markdown Notes, and 17 built-in + custom resource types.
- **Organization & Discovery**: Hierarchical/multi-assignment Collections, colored Tags, weighted PostgreSQL full-text + trigram search, multi-facet filtering, sorting, Grid & List views, and Dashboard Statistics cards.
- **Multi-User & Workspaces**: Email/password auth, email verification, password reset, session management, automatic Personal Workspaces, collaborative Team Workspaces, 4-role RBAC (`owner`, `admin`, `editor`, `viewer`), and strict tenant isolation.
- **Centralized Multi-Device Synchronization**: Server-authoritative sync with UUIDv7 IDs, optimistic concurrency (`version` -> `409 Conflict`), incremental change feeds (`sync_changes`), network failure recovery, and conflict resolution UX.
- **Data Portability**: Lossless Import & Export (Netscape Bookmark HTML, ResourceVault JSON, CSV).
- **MCP Server**: Dedicated authenticated `@modelcontextprotocol/sdk` package exposing 14 workspace tools over the HTTP API with scoped Personal Access Tokens (`rv_...`), destructive confirmation guards, and audit logging.
- **Self-Hosting & Cloud Parity**: One-command `docker compose up -d` with persistent PostgreSQL and local file volumes, local zero-SMTP mode, SMTP support, backup/restore scripts, and reverse-proxy compatibility.
- **Auditability & Settings**: Append-only workspace audit logs, user preferences, API token lifecycle management, and i18n-ready message catalogs.
- **Browser Extension (Post-Core-API Stabilization)**: Shared Manifest V3 extension for Chromium-based browsers and Firefox.

#### Explicitly Out of Scope (v1.0 Non-Goals)

- Built-in hosted AI summarization, vector/embedding search requiring paid LLM APIs, or proprietary cloud sync services.
- Real-time collaborative rich-text CRDT co-editing (server-authoritative optimistic locking covers concurrent edits safely without premature CRDT complexity).
- Full-page web archive/WARC mirroring (link capture, optional metadata/thumbnail extraction, and user-uploaded files/PDFs are supported instead).
- Native mobile apps (responsive web PWA ergonomics come first; API stability allows community mobile clients later).
- Paid tiers, telemetry/analytics trackers, or feature gating.

---

## 2. Zero-Cost Policy

Every essential capability in ResourceVault must remain **100% free, open-source, and self-hostable forever**.

| Subsystem          | Zero-Cost Core Implementation                                           | Prohibited Mandatory Dependencies            | Optional Replaceable Extension (Off by Default)     |
| ------------------ | ----------------------------------------------------------------------- | -------------------------------------------- | --------------------------------------------------- |
| **Database**       | Self-hosted PostgreSQL 17 (`postgres:17-alpine`)                        | Managed DB SaaS (Neon/Supabase/RDS required) | User-supplied external PostgreSQL 16+               |
| **Search**         | Native PostgreSQL `tsvector` FTS + `pg_trgm`                            | Algolia, Elastic Cloud, hosted Meilisearch   | None required                                       |
| **Authentication** | Better Auth (in-app, DB-backed)                                         | Clerk, Auth0, Cognito                        | Optional self-hosted OIDC/OAuth (post-v1)           |
| **File Storage**   | Local filesystem volume (`LocalStorageProvider`)                        | AWS S3, Cloudflare R2, Cloudinary            | Optional S3-compatible adapter (e.g., Garage/MinIO) |
| **Email Delivery** | `ConsoleEmailProvider` (local zero-SMTP) + standard SMTP (`nodemailer`) | Resend, SendGrid, Postmark                   | Any standard SMTP server (or dev Mailpit)           |
| **URL Metadata**   | Optional SSRF-protected direct server HTTP fetch                        | Microlink, Clearbit, Google Favicon API      | Disabled cleanly offline or by user/env setting     |
| **AI Integration** | Open-source MCP server connecting to user's own agent                   | OpenAI/Anthropic/Gemini API keys             | User brings any MCP-compatible client               |
| **Fonts & Assets** | Self-hosted `@fontsource/inter` & Lucide SVG icons                      | Mandatory external CDNs                      | None required                                       |
| **Monitoring**     | Structured JSON stdout logs + `/api/health`                             | Datadog, Sentry SaaS                         | Optional OpenTelemetry exporter (off by default)    |

All runtime and build dependencies must use OSI-approved, AGPL-3.0-compatible licenses audited automatically in CI.

---

## 3. User Personas

| Persona                                | Profile                                                                                            | Primary Goals                                                                                        | Key Constraints                                                                                          |
| -------------------------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| **P1 — Self-Hosting Knowledge Worker** | Developer, researcher, student, or creator running ResourceVault on localhost, NAS, or a small VPS | Save links, PDFs, courses, notes, and tools in one dark, fast UI accessible across laptop and phone  | Must work without SMTP, paid domain, or paid cloud services; fast backup/restore                         |
| **P2 — AI-Augmented Builder**          | Engineer using Antigravity, Claude Desktop, or Cursor daily                                        | Let AI agents search saved docs/repos, capture notes/resources, and organize tags/collections safely | Strict scoped PAT permissions, no accidental deletions, zero cross-workspace leaks, auditable MCP writes |
| **P3 — Small Team / OSS Maintainer**   | Technical lead or design/engineering team sharing curated resources                                | Maintain shared collections of docs, design references, repos, tools, and job/grant opportunities    | Clear RBAC (`owner`/`admin`/`editor`/`viewer`), invite links, audit trails, no silent edit overwrites    |
| **P4 — Open-Source Contributor**       | External engineer or translator contributing to ResourceVault                                      | Run tests locally, add importers/locales/adapters, submit PRs with confidence                        | Clean modular monorepo, reproducible Docker dev setup, clear architecture docs & automated tests         |

---

## 4. User Stories

### 4.1 Resource Capture & Management

- **US-01**: As P1, I want to add a resource by pasting a URL (with optional automatic title/description/favicon extraction) or creating a standalone Note/File, so I can capture any resource in seconds without third-party APIs.
- **US-02**: As P1, I want to classify each resource using built-in types (Website, Video, Course, GitHub Repo, PDF, AI Tool, Note, Job, etc.) or custom workspace types, so I can filter and browse diverse resources cleanly.
- **US-03**: As P1, I want to attach files (PDFs, images, documents) to resources with safe preview/download, so locally archived files live alongside web links.
- **US-04**: As P1, I want to favorite, archive, move to Trash, restore from Trash, or permanently delete resources (single or bulk), so I can keep my active dashboard uncluttered without fear of accidental data loss.
- **US-05**: As P1, I want to switch seamlessly between Grid view and List view matching the reference dashboard, so I can browse visually or scan dense lists quickly.

### 4.2 Organization, Search & Discovery

- **US-06**: As P1/P3, I want to organize resources into one or more Collections (with custom icons, colors, and optional nesting) and colored Tags, so resources are easy to group across multiple contexts.
- **US-07**: As P1/P3, I want fast full-text and partial-match search across titles, descriptions, notes, URLs, domains, and tags combined with multi-facet filters (type, collection, tag, view, date) and sorting, so I can locate any item instantly.
- **US-08**: As P1, I want summary statistics cards (Total Resources, Favorites, Collections, Tags Used) at the top of the dashboard, so I have immediate visibility into my workspace.

### 4.3 Multi-Device Synchronization

- **US-09**: As P1, I want resources created or edited on my laptop to appear automatically on my phone or second browser session, so my library stays centralized and consistent.
- **US-10**: As P1/P3, I want the system to detect when a resource was edited concurrently on another device and show a clear conflict resolution dialog instead of silently overwriting my work.
- **US-11**: As P1, I want clear visual sync status and resilient recovery after brief Wi-Fi/server drops, so I never lose unsaved form edits.

### 4.4 Authentication, Workspaces & Security

- **US-12**: As P1, I want to self-host ResourceVault in local mode without configuring SMTP and still register, sign in, and manage my personal workspace securely.
- **US-13**: As P3, I want to run a multi-user instance with SMTP email verification, password reset, active session revocation, Team Workspaces, and role-based invitations (`owner`/`admin`/`editor`/`viewer`).
- **US-14**: As P3, I want every workspace query strictly isolated and all sensitive/mutating actions recorded in an Audit Log, so team data remains private and accountable.

### 4.5 Import, Export & Portability

- **US-15**: As P1, I want to import browser bookmarks (Netscape HTML), CSV sheets, or ResourceVault JSON backups with a dry-run preview and duplicate handling (`skip`, `update`, `create_duplicate`), so migrating into ResourceVault is frictionless.
- **US-16**: As P1/P3, I want to export my full or filtered workspace as JSON, HTML bookmarks, or CSV at any time, so there is zero vendor lock-in.

### 4.6 MCP & Browser Extension

- **US-17**: As P2, I want to create scoped Personal Access Tokens (`rv_...`) bound to a single workspace and connect my MCP client (`stdio` or Streamable HTTP) to search, read, create, tag, favorite, organize, archive, restore, and export resources with confirmation on destructive actions.
- **US-18**: As P1/P2, I want a Chromium/Firefox browser extension (Phase 8) to save the current page or highlighted text directly to my self-hosted ResourceVault server with collection, tags, and favorite controls.

---

## 5. Resource Model & Resource Types

### 5.1 Built-in System Resource Types (17 Seeded + Custom)

| Slug                | Display Label                | Default Icon             | Typical Type-Specific `metadata` (JSONB)                                          |
| ------------------- | ---------------------------- | ------------------------ | --------------------------------------------------------------------------------- |
| `website`           | Website                      | `Globe`                  | `language`, `siteName`                                                            |
| `bookmark`          | Bookmark                     | `Bookmark`               | `readingStatus`, `referrer`                                                       |
| `video`             | Video                        | `PlayCircle`             | `channel`, `durationSeconds`, `platform`                                          |
| `course`            | Course                       | `GraduationCap`          | `provider`, `instructor`, `progressPercent`, `completed`                          |
| `tutorial`          | Tutorial                     | `BookOpenCheck`          | `difficulty`, `estimatedMinutes`, `stack`                                         |
| `article`           | Article                      | `Newspaper`              | `author`, `publishedAt`, `readTimeMinutes`                                        |
| `documentation`     | Documentation                | `FileCode2`              | `project`, `version`, `section`                                                   |
| `github_repository` | GitHub Repository            | `GitBranch`              | `ownerRepo`, `primaryLanguage`, `license`, `starsSnapshot`                        |
| `software_tool`     | Software Tool                | `Wrench`                 | `pricingModel`, `platforms`, `selfHostable`                                       |
| `ai_tool`           | AI Tool                      | `Sparkles`               | `category`, `openWeights`, `localCapable`                                         |
| `pdf`               | PDF Document                 | `FileText`               | `pageCount`, `author`, `documentYear`                                             |
| `file`              | File                         | `File`                   | `checksumNote`, `category`                                                        |
| `image`             | Image                        | `Image`                  | `width`, `height`, `sourceCredit`                                                 |
| `note`              | Note                         | `StickyNote`             | `pinned`, `format` (`markdown`)                                                   |
| `idea`              | Idea                         | `Lightbulb`              | `status` (`seed`/`exploring`/`planned`), `priority`                               |
| `job`               | Job                          | `Briefcase`              | `company`, `location`, `remote`, `salaryRange`, `applicationStatus`, `deadline`   |
| `opportunity`       | Opportunity                  | `Compass`                | `organization`, `kind` (`grant`/`cfp`/`fellowship`/`event`), `deadline`, `status` |
| _(custom)_          | User-Defined Workspace Types | Configurable Lucide icon | Custom workspace-defined key/value fields                                         |

### 5.2 Core Resource Attributes (Normalized Schema)

- **Identity & Scope**: `id` (UUIDv7), `workspaceId`, `ownerId`, `updatedById`, `resourceTypeId`
- **Content**: `title` (required), `url` (optional, strictly `http:`/`https:`), `normalizedUrl`, `domain`, `description`, `content` (optional sanitized Markdown body)
- **Visuals**: `faviconUrl`, `thumbnailAttachmentId`
- **Relationships (M:N / 1:N)**: `collections[]` (`resource_collections`), `tags[]` (`resource_tags`), `attachments[]` (`attachments`)
- **Lifecycle**: `isFavorite`, `isArchived` + `archivedAt`, `isTrashed` + `trashedAt`
- **Sync & Audit**: `version` (monotonic integer), `createdAt`, `updatedAt`, `metadata` (JSONB strictly for flexible type-specific attributes)

---

## 6. Core Features & Dashboard Specification

### 6.1 Visual Fidelity to Reference Screenshot

The desktop dashboard strictly reproduces [`docs/design/reference-dashboard.png`](./design/reference-dashboard.png) per [`docs/design/DESIGN_SPEC.md`](./design/DESIGN_SPEC.md):

- **Dark Inset Workspace Shell**: `#171717` outer shell + collapsible `256px` left sidebar framing a `#0A0A0A` rounded inset main canvas.
- **Left Sidebar**: Workspace switcher with brand orb + user avatar menu, quick search input (`⌘K`), collapsible `COLLECTIONS` (All Resources + custom collections with counts), collapsible colored `TAGS` pill cloud, `Favorites` / `Archive` / `Trash` lifecycle navigation, and bottom recessed settings/host utility pill.
- **Top Toolbar**: Sidebar toggle (`PanelLeft`), active view title, live full-text search input, Grid/List segmented toggle, Sort dropdown, Filter popover, high-contrast solid off-white **`+ Add Resource`** CTA (`#FAFAFA`), and minimal sync-status / utility icon buttons.
- **Statistics Cards**: 4-column metric row (`Total Resources` blue, `Favorites` amber, `Collections` purple, `Tags Used` emerald) aligned on the exact same rails as the 4-column card grid below.
- **Resource Cards (Grid) & Rows (List)**: Two-zone split card (`#222222` top preview band with centered `48×48` icon/favicon tile or cover thumbnail, hover/selection-revealed top-left multi-select checkbox, and floating Heart `#F42C37` & `...` menu; `#141414` lower zone with title, 2-line description, and tinted tag pills).
- **Bulk Resource Selection & Confirmed Bulk Delete**: Section header `Select All` defaults strictly to the currently displayed page (with an explicit opt-in banner to `"Select all X matching resources"` across paginated results), automatically resets on workspace/view/filter/search changes, reveals a contextual dark Bulk Action Toolbar only when `selectedCount > 0`, and requires explicit modal confirmation before moving items to Trash (default soft delete) or permanently deleting items in Trash view (with refcount-safe attachment cleanup).
- **Zero Dead Controls**: Every button, dropdown, menu item, filter, toggle, and modal action is fully wired to real backend API endpoints.

### 6.2 Multi-User, Workspaces & RBAC Matrix

| Capability                                                     | Owner | Admin |      Editor      |     Viewer      |
| -------------------------------------------------------------- | :---: | :---: | :--------------: | :-------------: |
| Read resources, collections, tags, stats, attachments          |  Yes  |  Yes  |       Yes        |       Yes       |
| Export workspace resources                                     |  Yes  |  Yes  |       Yes        |       Yes       |
| Create / edit / favorite / archive / trash / restore resources |  Yes  |  Yes  |       Yes        |       No        |
| Permanently delete trashed resources / Empty Trash             |  Yes  |  Yes  | Own trashed only |       No        |
| Create / edit / delete collections & tags; run imports         |  Yes  |  Yes  |       Yes        |       No        |
| Create / edit / delete custom resource types                   |  Yes  |  Yes  |        No        |       No        |
| View workspace audit logs                                      |  Yes  |  Yes  |        No        |       No        |
| Invite / remove members & update non-owner roles               |  Yes  |  Yes  |        No        |       No        |
| Manage personal PATs (scopes capped by user's workspace role)  |  Yes  |  Yes  |       Yes        | Yes (read-only) |
| Update workspace settings                                      |  Yes  |  Yes  |        No        |       No        |
| Delete workspace / transfer ownership                          |  Yes  |  No   |        No        |       No        |

### 6.3 Self-Hosting, Authentication & Sync Summary

- **Self-Hosting**: `docker compose up -d` starts PostgreSQL 17 + Next.js app with named persistent volumes (`rv_pgdata`, `rv_storage`), automatic or explicit Drizzle migrations, `/api/health`, and zero external paid services.
- **Authentication**: Better Auth unified **Email or Username** + password login (case-insensitive username resolution into the exact same account with anti-enumeration generic `401` errors and rate limiting), optional username on Sign Up and `/profile`, email verification (`EMAIL_PROVIDER=console` for local zero-SMTP mode or `smtp` via `nodemailer`), password reset, active session listing/revocation, and automatic Personal Workspace creation on signup.
- **Synchronization**: Server-authoritative with UUIDv7 IDs, `version` optimistic concurrency (`409 Conflict` + Merge/Keep/Load-Latest UI), incremental `sync_changes` polling on focus/interval/reconnect, and transient network backoff recovery.

### 6.4 MCP Server Capabilities (`apps/mcp` + `packages/mcp-core`)

Authenticated strictly via scoped PATs (`rv_...`) calling `/api/v1/*` (never direct DB), exposing 14 tools:
`search_resources`, `get_resource`, `list_collections`, `list_tags`, `create_resource`, `create_note`, `update_resource`, `tag_resource`, `manage_favorite`, `manage_collections`, `archive_resource`, `restore_resource`, `trash_resource` (destructive + confirmation guard), and `export_resources`.

### 6.5 Browser Extension Roadmap (Post-API Stabilization — Phase 8)

Manifest V3 shared codebase targeting Chromium-based browsers and Firefox: configurable self-hosted/cloud server URL, authenticated sign-in / scoped token storage, Save Current Page, Save Selected Text (context menu + popup), edit title/description/type/collections/tags/favorite, duplicate-URL badge, and direct `/api/v1/*` synchronization.

### 6.6 User Profile & Avatar Management

- **Self-Hosted Account Profile (`/profile` & `/settings`)**: Users can view their profile, edit their display name, request a verified email address change (via Better Auth — email remains unchanged until the verification link is completed), choose from 12 self-hosted built-in SVG avatars, or upload/replace/remove a custom profile image (`JPEG`, `PNG`, `WebP`, up to `UPLOAD_MAX_AVATAR_BYTES`, default `2 MiB`).
- **Private Storage & Consistent Display**: Custom avatars are stored privately through `LocalStorageProvider`, validated by extension + MIME + magic-byte signature, streamed only to their authenticated owner with sandboxed headers (`default-src 'none'; sandbox`), cleaned up automatically when replaced or removed, and displayed consistently across the sidebar, top header, account menus, `/profile`, and `/settings`. Zero external avatar CDN or Gravatar calls are made.

### 6.7 Markdown & Obsidian Vault Import

- **Import Modes**: Supports single `.md` files (paste or file picker), multiple `.md` files, recursive Obsidian vault folder selection (`webkitdirectory`), and cross-browser `.zip` vault archives with dry-run previews and upload progress indicators.
- **Markdown & Obsidian Compatibility**: Preserves standard Markdown/GFM content and unknown YAML frontmatter fields verbatim; maps nested folders to parent/child collections; extracts YAML and inline nested `#tags`; resolves `[[Internal Links]]`, `[[Note|Display Text]]`, `[[Note#Heading]]`, `![[Embedded Notes]]`, and aliases to linked workspace resources (while preserving unresolved links intact); ingests referenced images/PDFs/files with magic-byte checks and SHA-256 deduplication; and supports safe duplicate policies (`skip` default, `update`, `create_duplicate`). See [`docs/guides/MARKDOWN_OBSIDIAN_IMPORT.md`](./guides/MARKDOWN_OBSIDIAN_IMPORT.md).

### 6.8 Non-Functional Targets

- **Latency**: Dashboard initial load < 1.5s on local/LAN self-host; FTS search P95 < 150ms at 50k workspace resources.
- **Accessibility**: WCAG 2.1 AA, full keyboard navigation (`⌘K`/`/`, `n`, `Esc`), focus rings, semantic ARIA labels.
- **Internationalization**: Externalized locale catalogs (English default, contributor-extensible).
- **Security**: OWASP ASVS Level 2 alignment across auth, RBAC, uploads, CSP/XSS, CSRF, SSRF, and audit logs.
