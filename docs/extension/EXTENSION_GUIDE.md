# ResourceVault Cross-Browser Extension Guide

ResourceVault ships a free, open-source, lightweight **Manifest V3** browser extension (`@rv/extension`, `apps/extension`) built from a single shared TypeScript codebase for **Chromium-based browsers** (Chrome, Edge, Brave, Arc) and **Firefox**.

Save the current page, capture highlighted text snippets as Markdown notes, detect already-saved URLs before creating duplicates, assign collections, tags, and favorites, and stay synced with any self-hosted or cloud ResourceVault server—without ever storing your account password in the browser.

---

## 1. Architecture & Security Model

```text
Browser Extension (apps/extension — Shared MV3 TypeScript)
   │  Chromium: dist/chrome  (background.service_worker)
   │  Firefox:  dist/firefox (background.scripts + gecko settings)
   │
   │  Authenticated HTTPS/HTTP ONLY (/api/v1/*)
   │  Authorization: Bearer rv_live_...
   │  X-RV-Client: extension
   ▼
ResourceVault API Edge (apps/web) -> @rv/auth + @rv/api -> PostgreSQL 17
```

### Non-Negotiable Security & Architectural Invariants

1. **Shared MV3 Codebase, Zero Duplicated Business Logic, Lightweight Footprint**:
   - All browser-facing modules live in `apps/extension/src` and share canonical TypeScript DTOs from `@rv/types` and `@rv/validation` (`import type` only, zero runtime third-party bloat), while the ResourceVault `/api/v1/*` server remains the canonical Zod validation gate.
   - The extension **never** imports `@rv/database`, `@rv/auth`, `@rv/storage`, `@rv/api`, `pg`, or `drizzle-orm` (enforced statically by ESLint Boundary Rule 3).
   - Every read and mutation goes strictly through the authenticated `/api/v1/*` REST API with `X-RV-Client: extension` and `credentials: "omit"` (so ambient web session cookies are never sent alongside Bearer PATs).
   - Both browser builds emit lightweight split ES-module bundles targeting **Chromium 114+** and **Firefox 112+** with **zero `eval` or `new Function`** calls, keeping total footprint small and compatible with strict MV3 CSP and store linters.
2. **Zero Password Storage**:
   - The extension **never** prompts for, transmits, or stores your ResourceVault email password anywhere (`storage.local`, `storage.sync`, `localStorage`, cookies, or UI forms).
   - Authentication uses dedicated, revocable, least-privilege **Personal Access Tokens (`rv_live_...`)** minted while signed in to the web app at `/extension/connect` (or via `POST /api/v1/workspaces/:wsId/tokens`).
   - ResourceVault stores only a one-way SHA-256 hash of each token in PostgreSQL (`api_tokens`).
3. **Device-Local Credential Storage Only (`storage.local`)**:
   - Extension configuration, scoped PAT, workspace metadata, cached collections/tags, and pending capture drafts are stored strictly in browser **`storage.local`**—never `storage.sync`—so credentials never leak into cloud browser sync profiles.
   - Tokens are never injected into web pages or content scripts, and any `rv_...` pattern is automatically redacted from error messages.
4. **Least-Privilege Permissions & Dynamic Per-Origin Access**:
   - Required permissions are minimal: `activeTab`, `contextMenus`, `storage`, and `scripting`.
   - Broad `<all_urls>` host access is **never** requested at install time. Instead, the manifest declares `optional_host_permissions: ["https://*/*", "http://*/*"]`, and the extension requests host permission dynamically **only for the configured server scheme + host** using portless WebExtension MV3 match patterns (`${protocol}//${hostname}/*`, such as `http://localhost/*` for `http://localhost:3000` or `https://vault.example.com/*`, matching `normalizeServerOriginPattern`) when you connect.
   - Strict MV3 Content Security Policy (`extension_pages: "script-src 'self'; object-src 'none'"`), zero `eval`/`new Function`, and zero `innerHTML` usage with page or API text eliminate DOM XSS vectors.
5. **Runtime RBAC & Append-Only Audit Trail**:
   - Effective permissions are evaluated on every API call as `RolePermissions(workspace_member.role) ∩ TokenScopes(token.scopes)`.
   - Downgrading a workspace member from `editor` to `viewer` immediately blocks extension write actions (`403 Forbidden`), and revoking a token immediately invalidates it (`401 Unauthorized`).
   - Every extension write records an append-only row in PostgreSQL `audit_logs` with `actor_type = 'extension'` and `api_token_id` pointing to the exact browser token used.

---

## 2. Build Instructions

The extension builds locally with zero paid services or external image/build SaaS dependencies—bundled via `esbuild` with ESM code splitting (`splitting: true`, targeting **Chromium 114+** and **Firefox 112+**, zero runtime third-party bloat, zero `eval`/`new Function`) and deterministic dark-shell PNG icons generated in pure Node.js.

### Prerequisites

- Node.js `>= 22.0.0`
- `pnpm >= 10.0.0`

### Build Both Targets (Chrome + Firefox)

```bash
pnpm install
pnpm build:extension
# Equivalent workspace command:
pnpm --filter @rv/extension build
```

### Build a Single Browser Target

```bash
# Chromium (Chrome, Edge, Brave, Arc)
pnpm --filter @rv/extension build:chrome

# Firefox
pnpm --filter @rv/extension build:firefox
```

### Output Layout

Running the build produces lightweight, self-contained unpacked extension directories ready to load (~73 KB JS / ~97 KB total per target with shared ESM chunks and zero `eval`/`new Function`):

```text
apps/extension/dist/
├── chrome/
│   ├── manifest.json       # MV3 (Chromium 114+, background.service_worker)
│   ├── background.js
│   ├── popup.html / popup.css / popup.js
│   ├── options.html / options.css / options.js
│   ├── chunks/             # Shared split ESM chunks
│   └── icons/              # 16, 32, 48, 128 px PNG icons
└── firefox/
    ├── manifest.json       # MV3 (Firefox 112+, background.scripts + gecko settings)
    ├── background.js
    ├── popup.html / popup.css / popup.js
    ├── options.html / options.css / options.js
    ├── chunks/             # Shared split ESM chunks
    └── icons/              # 16, 32, 48, 128 px PNG icons
```

---

## 3. Loading the Extension in Your Browser

### Chrome, Edge, Brave, and Arc (Chromium)

1. Build the Chromium bundle (`pnpm --filter @rv/extension build:chrome` or `pnpm build:extension`).
2. Open your browser's extensions management page:
   - **Chrome**: `chrome://extensions`
   - **Edge**: `edge://extensions`
   - **Brave**: `brave://extensions`
   - **Arc**: `arc://extensions`
3. Enable **Developer mode** (toggle in the top-right corner).
4. Click **Load unpacked** and select:
   ```text
   <REPO_ROOT>/apps/extension/dist/chrome
   ```
5. Pin **ResourceVault** in your browser toolbar for one-click access.

### Firefox

#### Temporary Local Load (Development & Testing)

1. Build the Firefox bundle (`pnpm --filter @rv/extension build:firefox` or `pnpm build:extension`).
2. Open `about:debugging#/runtime/this-firefox` in Firefox.
3. Click **Load Temporary Add-on…**.
4. Select the generated manifest file:
   ```text
   <REPO_ROOT>/apps/extension/dist/firefox/manifest.json
   ```
5. The extension stays loaded until you restart Firefox.

#### Persistent Installs & Signing Notes (Firefox)

Standard release builds of Firefox require add-ons to be signed by Mozilla Add-ons (AMO) to persist across browser restarts:

- **Self-Distributed / Unlisted Signing via `web-ext`**:
  1. Create a free Mozilla Add-ons (AMO) developer API key.
  2. Package and sign `apps/extension/dist/firefox` as an unlisted add-on using `web-ext sign --source-dir apps/extension/dist/firefox --channel unlisted --api-key <ISSUER> --api-secret <SECRET>` (the default manifest ships `browser_specific_settings.gecko.id = "extension@resourcevault.app"` with `strict_min_version = "112.0"`; customize the Gecko ID if publishing your own fork).
  3. Install the signed `.xpi` file directly in Firefox (`about:addons` -> gear icon -> **Install Add-on From File…**).
- **Firefox Developer Edition / Nightly / ESR**:
  - You can optionally test unsigned `.xpi` packages (`web-ext build --source-dir apps/extension/dist/firefox`) by setting `xpinstall.signatures.required` to `false` in `about:config` (not supported on standard Firefox Release).

---

## 4. Configuring Any Self-Hosted or Cloud Server URL & Authenticating

ResourceVault works with **any** self-hosted instance (local `http://localhost:3000`, LAN/Tailscale host, or HTTPS reverse proxy such as `https://vault.example.com`) as well as cloud-hosted instances.

### Recommended Flow: Zero-Password Web Connect (`/extension/connect`)

1. Click the **ResourceVault** extension icon in your browser toolbar (or open the extension **Options** page).
2. Enter your **Server URL** (for example, `http://localhost:3000` or `https://vault.example.com` — trailing slashes are trimmed automatically; embedded URL credentials are rejected).
3. Click **Open Server to Generate Token** — this opens `${serverUrl}/extension/connect` in a new tab (if you are not signed in yet, ResourceVault redirects you to `/sign-in` first).
4. On `/extension/connect`:
   - Select your target **Workspace** (your role — `owner`, `admin`, `editor`, or `viewer` — is shown beside each workspace).
   - Enter a **Device / Browser Label** (e.g., `Chrome on Work Laptop`).
   - Pick a **Least-Privilege Scope Preset**:
     - **Read & Save (Recommended)**: `resources:read`, `resources:write`, `collections:read`, `tags:read`, `tags:write` _(automatically disabled if your workspace role is `viewer`)_.
     - **Read Only**: `resources:read`, `collections:read`, `tags:read`.
   - Choose a **Token Expiration** (`30 days`, `90 days`, `365 days`, or `No expiry`).
   - Click **Generate Extension Token** and copy the one-time `rv_live_...` token.
5. Return to the extension Popup or Options page, paste the `rv_live_...` token into the **Scoped Token** field, and click **Connect**.
6. Approve the browser's optional host permission prompt for your configured server's portless MV3 match pattern (e.g., `http://localhost/*` for `http://localhost:3000`, or `https://vault.example.com/*`).
7. The extension verifies your token via `GET /api/v1/me`, binds to the token's pinned workspace, and performs an initial sync of collections and tags.

### Managing & Revoking Extension Tokens

Visit `${serverUrl}/extension/connect` at any time to view active extension tokens (prefix, scopes, creation date, last used date, and expiration) and revoke individual browsers with one click. Revoked tokens are rejected with `401 Unauthorized` immediately.

### Alternative: Mint an Extension PAT via the REST API

You can also mint an extension-scoped token using `curl` with your authenticated session cookie:

```bash
curl -X POST "https://vault.example.com/api/v1/workspaces/<WORKSPACE_ID>/tokens" \
  -H "Content-Type: application/json" \
  -H "Origin: https://vault.example.com" \
  -b cookies.txt \
  -d '{
    "name": "Firefox Personal Laptop",
    "scopes": [
      "resources:read",
      "resources:write",
      "collections:read",
      "tags:read",
      "tags:write"
    ],
    "channelHint": "extension",
    "expiresInDays": 90
  }'
```

> **Security Tip:** Always use HTTPS (`https://...`) when connecting to a remote ResourceVault server so `Authorization: Bearer rv_live_...` headers are encrypted in transit. Use plain `http://` only for loopback (`http://localhost:3000` / `http://127.0.0.1:3000`) or private encrypted VPN tunnels (e.g., WireGuard/Tailscale).

---

## 5. Feature Walkthrough

### Save the Current Page

1. Navigate to any `http:` or `https:` webpage (internal browser pages such as `chrome://`, `edge://`, `about:`, and `file://` are intentionally excluded).
2. Click the **ResourceVault** toolbar icon.
3. The popup extracts the page's **Title**, **URL**, and meta **Description** automatically via on-demand `activeTab` + `scripting` injection (falling back gracefully to tab metadata on store/restricted pages).
4. Adjust any field before saving:
   - **Title**, **URL** (`http:`/`https:` validated), **Description**, and **Notes**
   - **Resource Type**: `bookmark`, `website`, `article`, `documentation`, `video`, `course`, `tutorial`, `github_repository`, `software_tool`, `ai_tool`, `note`, `idea`, `job`, `opportunity`
   - **Collections**: toggle one or more synced collection chips
   - **Tags**: toggle existing workspace tag pills, or create a new tag inline with **`+ Add tag`** (including tag tone/color selection; requires `tags:write`)
   - **Favorite**: toggle the crimson heart button
5. Click **Save to Vault**. Once saved, click **Open in ResourceVault** to view the entry in the web dashboard.

### Save Selected Text (Popup, Context Menu & Keyboard Shortcut)

- **Via Popup**: Highlight any passage on a webpage and click the ResourceVault toolbar icon. The popup automatically switches to **Save Selection / Note** mode (`resourceTypeSlug: "note"`), prefilling the title, a concise summary description, and the highlighted passage formatted as a Markdown blockquote with its source URL in **Notes**.
- **Via Right-Click Context Menu**:
  - Right-click any page -> **Save page to ResourceVault** (quick-saves as a `bookmark` and flashes a green `✓` badge on the toolbar icon, or crimson `!` if unauthenticated/failed).
  - Highlight text and right-click -> **Save selected text to ResourceVault** (quick-saves a Markdown `note` with source attribution).
  - Right-click any hyperlink -> **Save link to ResourceVault** (quick-saves the link target).
- **Via Keyboard Shortcuts**:
  - `Alt+Shift+S` (`_execute_action`): Open the ResourceVault quick-save popup.
  - `Alt+Shift+N` (`save-selection`): Capture the active selection into a pending draft in `storage.local` and open the popup for review/tagging (if the browser restricts auto-opening the popup, the toolbar icon flashes a badge indicating your draft is ready when you click the icon).

### Duplicate-URL Detection & Optimistic `409` Conflict Protection

- Whenever you open the popup on a capturable webpage, the extension searches your workspace (active library and archived fallback) for existing non-trashed resources matching the page's **normalized URL** (case-insensitive hostname, stripped default port/trailing slash, and stripped tracking parameters such as `utm_*`, `fbclid`, `gclid`, and `ref`).
- If the page is already in your vault, the popup shows an **"Already saved in your vault"** banner with an **Edit existing** button.
- Clicking **Edit existing** loads the saved resource's title, description, notes, type (preserving built-in and custom resource types), collections, tags, favorite state, and current `version`.
- Submitting edits sends `PATCH /api/v1/workspaces/:wsId/resources/:id` with `expectedVersion`. If another browser, web tab, or MCP client modified the resource in the meantime, the server responds with `409 VERSION_CONFLICT` and returns `currentEntity` so you can reload the latest server state instead of silently overwriting concurrent edits.

### Live Delta Sync (`/sync/state` & `/sync/changes`)

- The extension maintains a lightweight device-local sync anchor (`lastSyncSeq`) alongside cached collections and tags in `storage.local`.
- Clicking **Sync** in the popup header (or **Test Connection & Sync** in Options) queries `GET /api/v1/workspaces/:wsId/sync/changes?since=<lastSyncSeq>&includeEntities=false`:
  - **Incremental deltas**: refreshes collections and tags only when relevant workspace changes occurred, advancing `lastSyncSeq` only after local persistence succeeds.
  - **Full resync fallback**: on first connect, manual full resync, or when the server signals `fullResyncRequired: true`, the extension re-fetches `/collections`, `/tags`, and `/sync/state`.
  - **Graceful scope handling**: if a restricted PAT omits `collections:read` or `tags:read` (`403`), sync degrades cleanly to an empty local list rather than blocking resource saving.

---

## 6. Testing & Troubleshooting Checklist

### Running Automated Verification

```bash
# 1. Build both Chromium & Firefox MV3 targets
pnpm --filter @rv/extension build

# 2. Typecheck extension & web connect page
pnpm --filter @rv/extension typecheck
pnpm --filter @rv/web typecheck

# 3. Verify ESLint & Boundary Rules (zero DB/auth/API imports in extension or web client components)
pnpm lint

# 4. Run extension unit tests (config, storage, client, sync, context menus, manifest checks)
pnpm exec vitest run apps/extension/src/extension.test.ts

# 5. Run live HTTP + real PostgreSQL 17 integration tests (auth, RBAC, duplicates, 409 conflicts, audit_logs)
pnpm exec vitest run tests/integration/extension-api.test.ts
```

### Troubleshooting

- **`401 Unauthorized` when connecting or saving**:
  - Verify the token begins with `rv_live_` (no extra whitespace or line breaks), has not expired, and was not revoked on `/extension/connect`.
  - Use **Disconnect (Clear Token)** in Options and generate a fresh token from `/extension/connect`.
- **`403 Forbidden` when saving a page, saving selected text, or creating an inline tag**:
  - Check the token's scopes on `/extension/connect` (creating resources requires `resources:write`; creating tags inline requires `tags:write`).
  - Check your workspace role: `EffectivePermissions = Role ∩ Scopes`. If your workspace role was downgraded to `viewer`, write operations are immediately denied even with a previously issued write token.
- **Browser blocks requests to your self-hosted Server URL (`Failed to fetch` / permission error)**:
  - Open extension **Options** and verify host permission is granted for your server's portless MV3 match pattern (e.g., `http://localhost/*` or `https://your-host/*`). Click the permission grant button if needed.
  - Confirm your ResourceVault server is reachable (`GET ${serverUrl}/api/health`) and uses a valid TLS certificate when running over HTTPS.
- **`409 VERSION_CONFLICT` when updating an existing resource**:
  - Another device or session edited the resource after your popup opened. Click the conflict reload action to load the server's latest version (`currentEntity`), re-apply your edits, and save again.
- **Cannot capture `chrome://`, `edge://`, `about:`, or extension store pages**:
  - Browsers prohibit extensions from reading or injecting scripts into privileged browser pages. Only standard `http:` and `https:` pages can be captured automatically; you can still create standalone notes manually in the popup.
- **Firefox temporary add-on disappears after restarting the browser**:
  - Expected behavior for `about:debugging` temporary installs. Sign the built `apps/extension/dist/firefox` package via `web-ext sign` (unlisted or public AMO) for a persistent installation.
- **Context menu click shows a crimson `!` badge**:
  - Usually indicates the extension is not connected yet, your PAT lacks `resources:write`, the active tab URL is non-capturable, or the server is unreachable. Open the popup or Options page to inspect connection and sync status.

### Security Hygiene Checklist

- [ ] Generate a separate named extension token per browser/device via `/extension/connect`.
- [ ] Prefer **Read Only** tokens on shared or kiosk browsers where you only need saved-status indicators.
- [ ] Set a finite expiration (`90 days` or `365 days`) and rotate tokens periodically.
- [ ] Always terminate TLS (HTTPS) in front of remote self-hosted instances.
- [ ] Periodically inspect `audit_logs` where `actor_type = 'extension'` to review extension activity.
