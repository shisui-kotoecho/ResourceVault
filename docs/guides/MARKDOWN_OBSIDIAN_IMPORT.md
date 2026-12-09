# Markdown & Obsidian Vault Import Guide

ResourceVault includes a zero-cost, 100% self-hosted **Markdown & Obsidian Vault Importer** (`packages/api/src/markdown-obsidian-parser.ts` + `ImportExportService`) with dry-run previews, nested folder-to-collection mapping, internal wikilink resolution, referenced attachment ingestion with SHA-256 deduplication, and hardened ZIP/upload security — requiring **zero external APIs or paid services**.

---

## 1. Import Methods

Open **Account Menu -> Import & Export -> Import** on the ResourceVault dashboard (requires workspace `owner`, `admin`, or `editor` permissions).

### A. Import a Single Markdown File

1. Select **Markdown (.md)** as the source format.
2. Either:
   - Click **Choose File** and pick a `.md` or `.markdown` file, **or**
   - Paste Markdown content directly into the editor box.
3. Configure optional flags (folder mapping, inline `#tag` extraction, wikilink label conversion) and choose a **Duplicate Policy** (`Skip duplicates` is the safe default).
4. Click **Preview Import** to review the parsed title, tags, collections, links, and any warnings before writing to PostgreSQL.
5. Click **Execute Import** to commit the note into your active workspace.

### B. Import Multiple Markdown Files

1. Select **Obsidian Vault** (or **Markdown (.md)** and select multiple files in the file picker).
2. Click **Select .md Files** and pick multiple `.md` / `.markdown` files (and any companion images/PDFs in the same selection).
3. Click **Preview Import** to verify detected notes, attachments, links, and duplicate matches.
4. Click **Execute Import** and monitor upload/import progress until the summary card appears.

### C. Import a Complete Obsidian Vault

ResourceVault supports two cross-browser ways to import an entire Obsidian vault recursively:

1. **Select Vault Folder (Chromium / Firefox / Edge / Safari with `webkitdirectory`)**:
   - Choose **Obsidian Vault** -> click **Select Vault Folder** -> pick your vault root folder.
   - ResourceVault recursively scans Markdown notes and supported attachment files while automatically skipping Obsidian internal directories (`.obsidian/`, `.trash/`, `.git/`, `.stfolder/`, `node_modules/`, `__MACOSX/`).
   - Folder paths (e.g., `Engineering/Backend/Postgres/Tuning.md`) are converted into nested ResourceVault collections (`Engineering -> Backend -> Postgres`).
2. **Upload Vault `.zip` Archive (Cross-Browser Reliable Alternative)**:
   - Compress your vault directory into a standard PKZIP (`.zip`) file (e.g., Finder "Compress", Windows "Send to -> Compressed (zipped) folder", or `zip -r my-vault.zip MyVault/`).
   - Choose **Obsidian Vault** -> click **Upload Vault .zip** -> select the `.zip` archive.
   - ResourceVault extracts both Markdown notes and referenced attachments server-side using Node's built-in `node:zlib` (zero third-party archive libraries) with strict ZIP Slip and ZIP bomb defenses.

---

## 2. Supported Markdown & Obsidian Syntax

| Feature                           | Supported Syntax                                                                                                                                                         | How ResourceVault Imports It                                                                                                                                                                                                                                |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Standard Markdown & GFM**       | Headings (`#`–`######`), lists, task lists, tables, fenced/inline code, blockquotes, links                                                                               | Preserved intact in `resources.content` and rendered safely via `SafeMarkdown` (`remark-gfm` + `rehype-sanitize`)                                                                                                                                           |
| **YAML Frontmatter**              | `title`, `description`/`summary`, `url`/`source`/`link`, `tags`, `collections`/`folder`, `aliases`, `favorite`/`starred`, `archived`, `type`, plus arbitrary custom keys | Standard keys map to ResourceVault fields; **all unknown frontmatter keys are preserved verbatim** in `metadata.frontmatter` (prototype-pollution keys `__proto__`, `constructor`, `prototype` are stripped; non-`http:`/`https:` URLs are rejected safely) |
| **Tags & Nested Tags**            | YAML `tags: [postgres, dev/backend]` and inline `#tags`, `#dev/backend`, `#note_2026`                                                                                    | Normalized and linked as workspace tags. Tags inside fenced code blocks, inline `` `code` ``, URL fragments (`https://...#anchor`), and pure numbers (`#123`) are ignored                                                                                   |
| **Internal Wikilinks**            | `[[Note Name]]`, `[[Note Name\|Display Text]]`, `[[Folder/Note#Heading]]`, `[[Folder/Note#Heading\|Alias]]`, `![[Embedded Note]]`                                        | Extracted into `metadata.obsidian.wikilinks` and resolved against imported + existing workspace notes                                                                                                                                                       |
| **Embedded Images & Attachments** | `![[diagram.png]]`, `![[assets/diagram.png\|System Diagram]]`, `[[docs/spec.pdf]]`, `![Alt](./assets/pic.webp)`, `[Spec](../docs/spec.pdf)`                              | Resolved against files included in the vault upload/ZIP, validated by magic bytes, stored privately, and rewritten to authenticated workspace attachment URLs                                                                                               |
| **Folder Hierarchy**              | Nested folders (`Engineering/Backend/SQL.md`)                                                                                                                            | Mapped to nested parent/child collections when **Map folder hierarchy to nested collections** is enabled                                                                                                                                                    |

---

## 3. How Internal Links & Attachments Are Handled

### Internal Obsidian Links

During **Preview** and **Execute**, ResourceVault maintains a mapping between normalized vault file paths (`metadata.obsidian.vaultPath`) and PostgreSQL resource IDs:

1. **Resolution Order**: For each wikilink target, ResourceVault matches by:
   - Relative vault path from the linking note's directory,
   - Normalized full vault path (case-insensitive, with or without `.md`),
   - Obsidian shortest-path filename stem (basename without `.md`),
   - Frontmatter `aliases` and note titles.
2. **Resolved Links**: Recorded in `metadata.obsidian.wikilinks` with `resolved: true`, `targetResourceId`, and `targetVaultPath`. In the **Resource Detail Drawer**, resolved links render as interactive chips — clicking one opens the linked note directly.
3. **Unresolved Links**: Recorded with `resolved: false, targetResourceId: null`. Original `[[Unresolved Link]]` text is **preserved verbatim** in Markdown content and shown as a plain badge in the drawer (never rewritten into a broken URL).
4. **Optional Conversion Toggle**: Leaving **Convert `[[wikilinks]]` into readable Markdown labels** unchecked preserves original Obsidian link syntax; enabling it formats labels in Markdown while keeping structured link metadata intact.

### Referenced Attachments & Embedded Images

1. **Supported Attachment Formats**: `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.pdf`, `.txt`, `.json`, `.csv`.
2. **Magic-Byte Validation**: Every referenced attachment is inspected via `inspectFileMagicBytes` (verifying real binary signatures, blocking HTML/SVG/executables masquerading as images, and rejecting oversized files).
3. **Private Storage & Workspace Isolation**: Valid attachments are stored through `LocalStorageProvider` (`<workspaceId>/<YYYY>/<MM>/<uuidv7>.<ext>`) and streamed exclusively through `/api/v1/workspaces/:wsId/attachments/:attachmentId/download` (with `?inline=1` for safe raster images) under hardened headers (`Content-Security-Policy: default-src 'none'; sandbox`, `X-Content-Type-Options: nosniff`). Non-members receive HTTP `403`.
4. **SHA-256 Deduplication**: Re-importing the same vault (e.g., with `Update existing`) hashes each attachment with SHA-256 and reuses existing `(workspaceId, resourceId, sha256)` rows instead of storing duplicate files on disk.
5. **Safe Markdown Rendering**: `SafeMarkdown` strictly allowlists only `http://`, `https://`, `mailto:`, and verified same-origin `/api/v1/workspaces/<uuid>/attachments/<uuid>/download(?inline=1)` URLs — blocking `javascript:`, `data:`, `vbscript:`, arbitrary relative paths, and raw HTML/SVG.

---

## 4. Duplicate Handling & Partial Failure Recovery

| Duplicate Policy                | Behavior on Matching Note (by normalized URL, `vaultPath`, or title)                                                                                 |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Skip duplicates** _(Default)_ | Leaves existing resources untouched and increments `skipped`                                                                                         |
| **Update existing**             | Merges updated content, metadata, collections, and tags into the matching resource (incrementing `version` and deduplicating attachments by SHA-256) |
| **Create duplicate**            | Imports the matching note as a separate new resource row                                                                                             |

- **Partial Failure Safety**: Valid notes and valid attachments in a vault are committed even if individual entries fail validation (for example, an oversized `.md` file > 512 KiB, a spoofed `evil.png` containing HTML bytes, or an unsupported `.exe` file). Rejected items and skipped files are reported explicitly in the preview and execute `errors` / `warnings` summaries.

---

## 5. Security Controls & Upload Limits

- **ZIP Slip / Path Traversal Prevention**: Rejects `..`, Windows `..\`, absolute `/...`, drive letters (`C:\...`), and NUL bytes in both `.zip` entries and multipart `relativePaths`.
- **ZIP Bomb Protection**: Enforces compressed archive cap (**25 MiB**), total extracted cap (**40 MiB**), single-note cap (**512 KiB**), single-attachment cap (**10 MiB**), note count cap (**2,000**), attachment count cap (**500**), and bounded decompression (`inflateRawSync({ maxOutputLength })`) that defeats central-directory uncompressed-size spoofing.
- **No Execution of Imported Content**: Imported files are never executed or served from a public static directory; Markdown is rendered through `rehype-sanitize` under strict nonce-based CSP (`script-src 'self' 'nonce-...' 'strict-dynamic'`).
- **Workspace Authorization & Audit Logging**: Every preview and execute request enforces `WorkspaceAuthorizationService` (`resources:write`), same-origin CSRF checks, PostgreSQL sliding-window rate limiting, and append-only `audit_logs`.

---

## 6. Known Limitations

1. **Dynamic Obsidian Plugins & Canvas**: Obsidian `.canvas` JSON boards, Dataview queries, Templater scripts, and community plugin code blocks are not executed; `.canvas` and other unsupported non-Markdown extensions are skipped with warnings, while fenced plugin code blocks inside `.md` notes are preserved verbatim as code blocks.
2. **Inline Transclusion (`![[Note]]`)**: Embedded note references (`![[Other Note]]`) are resolved to `targetResourceId` and clickable in the drawer's **Internal Links** panel, rather than recursively inlining the target note's full body text into the parent note.
3. **Heading / Block Anchors**: `[[Note#Heading]]` resolves to the target note resource; deep scrolling to `#Heading` or `^block-id` anchors inside the drawer is not yet implemented.
4. **Unsupported Media & Archives**: Video/audio files (`.mp4`, `.mp3`), `.svg` files (blocked to prevent stored XSS), Office binaries (`.docx`/`.xlsx`), and executables are skipped with warnings rather than imported as attachments.
5. **Per-Import Size Caps**: Very large vaults exceeding **40 MiB** extracted content, **2,000 Markdown notes**, or **500 attachments** should be imported in per-folder batches.
6. **Encoding**: Markdown files must be valid UTF-8 without NUL bytes; non-UTF-8 or binary files masquerading as `.md` are skipped with warnings.
