# ResourceVault Browser Extension (`@rv/extension`)

Lightweight, zero-dependency, cross-browser **Manifest V3** TypeScript extension for **Chromium-based browsers** (Chrome, Edge, Brave, Arc) and **Firefox**.

## Architecture & Security Model

- **HTTP-Only Boundary**: Communicates exclusively with any self-hosted or cloud ResourceVault server over `/api/v1/*` with `Authorization: Bearer <token>` and `X-RV-Client: extension`. Never imports database, storage, or server-only modules.
- **Zero Password Storage**: Never collects, prompts for, transmits, or stores user passwords. Uses scoped Personal Access Tokens (`rv_live_...`), with a one-click button opening `${serverUrl}/extension/connect` to mint a least-privilege token while signed in.
- **Device-Local Storage Only**: Persists configuration, token, sync cursor, and cached collections/tags strictly in `storage.local` (never `storage.sync`, so credentials never leak to cloud browser sync profiles).
- **Least-Privilege Permissions**:
  - Static permissions: `activeTab`, `contextMenus`, `storage`, `scripting`.
  - Dynamic origin access: `optional_host_permissions` requested solely for the exact configured server host match pattern (`${protocol}//${hostname}/*`, e.g. `http://localhost/*` or `https://vault.example.com/*`, per Chrome & Firefox MV3 match-pattern syntax).
  - Strict MV3 CSP: `script-src 'self'; object-src 'none'` — zero `eval`, zero `new Function`, and zero `innerHTML` in Popup or Options UI (all dynamic DOM nodes built with `document.createElement` + `textContent`).
  - Lightweight split ESM bundle targeting Chromium `114+` and Firefox `112+` (~73 KB total JS / ~97 KB unpacked per browser target).

## Features

- **Save Current Page**: Auto-extracts active tab title, URL, and meta description; supports 14 resource types, collections, 7-tone tags + inline tag creation, and favorites.
- **Save Selected Text / Note**: Automatically detects highlighted page text (or via right-click `"Save selected text to ResourceVault"` / `Alt+Shift+N`) and formats a clean Markdown blockquote with source link as a `note` resource.
- **Duplicate-URL Detection & Optimistic Concurrency**: Normalizes URLs (stripping `utm_*`, `fbclid`, `gclid`, `ref`, trailing slashes, and `www.`) to surface already-saved resources with an **Edit existing** flow backed by `expectedVersion` and explicit `409 VERSION_CONFLICT` recovery (**Reload latest** or **Overwrite with my edits**).
- **Right-Click Context Menus**: Save page, save selected text, or save any link directly with emerald (`✓`) / crimson (`!`) badge feedback.
- **Live Incremental Sync**: Syncs collections, tags, and monotonic sequence cursors against `/api/v1/workspaces/:wsId/sync/state` and `/sync/changes`, gracefully handling offline mode and restricted PAT scopes.

## Build Commands

From the repository root:

```bash
# Build both Chrome and Firefox Manifest V3 targets
pnpm --filter @rv/extension build

# Build a single target
pnpm --filter @rv/extension build:chrome
pnpm --filter @rv/extension build:firefox

# Typecheck & unit tests
pnpm --filter @rv/extension typecheck
pnpm exec vitest run apps/extension/src/extension.test.ts
```

Build outputs:

- Chromium (`Chrome`, `Edge`, `Brave`, `Arc`): `apps/extension/dist/chrome/`
- Firefox: `apps/extension/dist/firefox/`

## Loading Locally

### Chrome / Edge / Brave / Arc

1. Open `chrome://extensions` (or `edge://extensions`, `brave://extensions`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select `apps/extension/dist/chrome`.

### Firefox

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…** and select `apps/extension/dist/firefox/manifest.json`.
