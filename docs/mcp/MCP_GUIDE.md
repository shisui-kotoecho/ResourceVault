# ResourceVault MCP Server Guide

ResourceVault ships an official, zero-cost, open-source **Model Context Protocol (MCP)** server (`@rv/mcp` + `@rv/mcp-core`, built on `@modelcontextprotocol/sdk`) so AI assistants and IDE agents (Claude Desktop, Cursor, VS Code, Windsurf, Cline, and any Streamable HTTP MCP client) can safely search, organize, create, annotate, and export resources in your self-hosted ResourceVault instance.

---

## 1. Architecture & Security Model

```text
MCP Client (Claude / Cursor / VS Code / HTTP Client)
   │  stdio JSON-RPC  OR  Streamable HTTP (POST /mcp + Bearer rv_...)
   ▼
ResourceVault MCP Server (apps/mcp + packages/mcp-core)
   │  Authenticated HTTPS/HTTP ONLY (/api/v1/*)
   │  Authorization: Bearer rv_live_...
   │  X-RV-Client: mcp
   ▼
ResourceVault API Edge (apps/web) -> @rv/auth + @rv/api -> PostgreSQL 17
```

### Non-Negotiable Security Invariants

1. **HTTP-Only Boundary (Zero Database Access)**: `packages/mcp-core` and `apps/mcp` **never** import `@rv/database`, `@rv/auth`, `@rv/storage`, `@rv/api`, `pg`, or `drizzle-orm` (enforced statically by ESLint Boundary Rule 3 and automated tests). Every action flows through the authenticated `/api/v1/*` REST API.
2. **Mandatory Scoped Personal Access Tokens (`rv_...`)**:
   - Tokens are 256-bit random secrets (`rv_live_...`), shown once at creation and stored strictly as SHA-256 hashes in `api_tokens`.
   - Unauthenticated requests to `/mcp` or `/api/v1/*` are immediately rejected with HTTP `401 Unauthorized` before touching MCP handlers or exposing any workspace data.
3. **Workspace Pinning & User Isolation**:
   - Every PAT is pinned server-side to a single `workspace_id`. Even if an MCP tool call supplies another workspace UUID, `AuthorizationService` rejects cross-workspace access (`403 Forbidden` / `404 Not Found`).
   - In Streamable HTTP mode, each HTTP request instantiates an isolated stateless MCP server bound strictly to **that caller's** `Authorization: Bearer rv_...` header—credentials are never cached or shared across users.
4. **Runtime Role ∩ Scope Intersection**:
   - Effective permissions are computed on every request as:
     `EffectivePermissions = RolePermissions(workspace_member.role) ∩ TokenScopes(token.scopes)`.
   - Downgrading a user's workspace role (e.g., `editor` -> `viewer`) immediately revokes write access on all existing write-scoped PATs without waiting for expiration.
   - Revoking a token immediately invalidates it (`401`).
5. **Append-Only Audit Logging**:
   - Every MCP request sends `X-RV-Client: mcp`. Mutating operations automatically record `actor_type = 'mcp'` and `api_token_id` in PostgreSQL `audit_logs`.
6. **Destructive Confirmation Guards**:
   - `trash_resource` (moving to Trash or permanent deletion) and `manage_collections` with `action: "delete"` refuse execution unless explicitly confirmed—either via MCP **elicitation** (when supported by the client) or explicit `confirm: true`.
7. **Streamable HTTP Hardening**:
   - Binds to loopback `127.0.0.1:3100` by default.
   - Validates the `Origin` header on every `/mcp` request against `MCP_ALLOWED_ORIGINS` (defaulting to `APP_URL` + loopback `http://localhost:*`, `http://127.0.0.1:*`, `http://[::1]:*`) to prevent DNS-rebinding attacks (`403 Forbidden` on mismatch).
   - Enforces a 1 MiB POST request body limit (`413 Payload Too Large`).
   - Exposes `GET /health` with liveness metadata only (zero private data).

---

## 2. Generating & Revoking Scoped PATs

Create dedicated, least-privilege tokens per AI client so you can revoke one client without disrupting others.

### Least-Privilege Scope Presets

| Preset                          | Scopes                                                                                                                 | Capabilities                                                                                       |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| **Read-Only Research**          | `resources:read`, `collections:read`, `tags:read`, `export:read`                                                       | Search, read details, list collections & tags, export backups; **all write/delete blocked**        |
| **Read + Write Curation**       | `resources:read`, `resources:write`, `collections:read`, `collections:write`, `tags:read`, `tags:write`, `export:read` | Above + create bookmarks/notes, edit, tag, favorite, organize collections, archive, trash, restore |
| **Full Maintenance (+ Delete)** | Above + `resources:delete`                                                                                             | Above + permanent deletion (`trash_resource` with `permanent: true, confirm: true`)                |

> **Note:** A user can only mint scopes allowed by their own workspace role (`viewer` cannot mint `resources:write` or `resources:delete`).

### Create a PAT via the REST API

Authenticate with your session cookie (`POST /api/auth/sign-in/email`) and call `POST /api/v1/workspaces/:wsId/tokens`:

```bash
# Example: Mint a Read + Write MCP token expiring in 90 days
curl -X POST "http://localhost:3000/api/v1/workspaces/<WORKSPACE_ID>/tokens" \
  -H "Content-Type: application/json" \
  -H "Origin: http://localhost:3000" \
  -b cookies.txt \
  -d '{
    "name": "Claude Desktop (Curation)",
    "scopes": [
      "resources:read",
      "resources:write",
      "collections:read",
      "collections:write",
      "tags:read",
      "tags:write",
      "export:read"
    ],
    "channelHint": "mcp",
    "expiresInDays": 90
  }'
```

Copy the returned `data.token` (`rv_live_...`) immediately—ResourceVault never stores or shows the plaintext token again.

### List Active Tokens

```bash
curl "http://localhost:3000/api/v1/workspaces/<WORKSPACE_ID>/tokens" \
  -b cookies.txt
```

### Revoke a Token

```bash
curl -X DELETE "http://localhost:3000/api/v1/workspaces/<WORKSPACE_ID>/tokens/<TOKEN_ID>" \
  -H "Origin: http://localhost:3000" \
  -b cookies.txt
```

---

## 3. Building & Running the MCP Server

### Local Build (Standalone Bundle)

```bash
pnpm install
pnpm --filter @rv/mcp build
```

This produces a self-contained Node 22 ESM CLI bundle at `apps/mcp/dist/cli.mjs`.

### Transport Modes

- **`stdio` (default)** — ideal for local desktop apps & IDEs (Claude Desktop, Cursor, VS Code, Windsurf, Cline). Requires `RV_API_BASE_URL` and `RV_API_TOKEN`:

  ```bash
  RV_API_BASE_URL=http://127.0.0.1:3000 \
  RV_API_TOKEN=rv_live_your_token_here \
  node apps/mcp/dist/cli.mjs --transport stdio
  ```

- **`http` (`streamable-http`)** — stateless HTTP MCP endpoint (`POST /mcp` + `GET /health`), ideal for remote/Docker deployments or multiple users authenticating with their own Bearer PATs:

  ```bash
  RV_API_BASE_URL=http://127.0.0.1:3000 \
  MCP_HTTP_HOST=127.0.0.1 \
  MCP_HTTP_PORT=3100 \
  node apps/mcp/dist/cli.mjs --transport http
  ```

### Environment Variables

| Variable                  | Transport | Default                                                    | Description                                                           |
| ------------------------- | --------- | ---------------------------------------------------------- | --------------------------------------------------------------------- |
| `MCP_TRANSPORT`           | Both      | `stdio`                                                    | `stdio` or `http` (`streamable-http`)                                 |
| `RV_API_BASE_URL`         | Both      | `http://127.0.0.1:3000`                                    | ResourceVault server URL (no trailing `/api/v1` needed)               |
| `RV_API_TOKEN`            | `stdio`   | _(required)_                                               | Scoped Personal Access Token (`rv_...`)                               |
| `RV_WORKSPACE_ID`         | `stdio`   | _(auto from PAT)_                                          | Optional workspace UUID; defaults to the PAT's pinned workspace       |
| `RV_MCP_TIMEOUT_MS`       | Both      | `15000`                                                    | Upstream HTTP timeout in ms (`1000`–`60000`)                          |
| `MCP_HTTP_HOST`           | `http`    | `127.0.0.1`                                                | Bind host (`0.0.0.0` inside Docker container)                         |
| `MCP_HTTP_PORT`           | `http`    | `3100`                                                     | Listen port                                                           |
| `MCP_ALLOWED_ORIGINS`     | `http`    | `APP_URL` + `http://localhost:*`, `127.0.0.1:*`, `[::1]:*` | Comma-separated allowed `Origin` headers for DNS-rebinding protection |
| `MCP_HTTP_MAX_BODY_BYTES` | `http`    | `1048576` (1 MiB)                                          | Maximum JSON-RPC request body size (`1024`–`10485760`)                |

---

## 4. Client Configurations

Replace `/ABS/PATH/TO/ResourceVault` with the absolute path to your repository checkout and `rv_live_YOUR_SCOPED_TOKEN` with your generated PAT.

### Claude Desktop (`stdio`)

Edit your Claude Desktop config file:

- **macOS**: `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Windows**: `%APPDATA%\Claude\claude_desktop_config.json`
- **Linux**: `~/.config/Claude/claude_desktop_config.json`

```json
{
  "mcpServers": {
    "resourcevault": {
      "command": "node",
      "args": ["/ABS/PATH/TO/ResourceVault/apps/mcp/dist/cli.mjs", "--transport", "stdio"],
      "env": {
        "RV_API_BASE_URL": "http://127.0.0.1:3000",
        "RV_API_TOKEN": "rv_live_YOUR_SCOPED_TOKEN"
      }
    }
  }
}
```

### Cursor (`stdio` or Streamable HTTP)

Create or edit `.cursor/mcp.json` (project-scoped) or `~/.cursor/mcp.json` (global):

**Option A — Local `stdio`:**

```json
{
  "mcpServers": {
    "resourcevault": {
      "command": "node",
      "args": ["/ABS/PATH/TO/ResourceVault/apps/mcp/dist/cli.mjs", "--transport", "stdio"],
      "env": {
        "RV_API_BASE_URL": "http://127.0.0.1:3000",
        "RV_API_TOKEN": "rv_live_YOUR_SCOPED_TOKEN"
      }
    }
  }
}
```

**Option B — Streamable HTTP (local or Docker `--profile mcp`):**

```json
{
  "mcpServers": {
    "resourcevault": {
      "url": "http://127.0.0.1:3100/mcp",
      "headers": {
        "Authorization": "Bearer rv_live_YOUR_SCOPED_TOKEN"
      }
    }
  }
}
```

### VS Code (GitHub Copilot / MCP)

Create `.vscode/mcp.json` in your workspace (uses VS Code secret input prompts so tokens are never committed to Git):

```json
{
  "inputs": [
    {
      "type": "promptString",
      "id": "resourcevault-token",
      "description": "ResourceVault Scoped PAT (rv_live_...)",
      "password": true
    }
  ],
  "servers": {
    "resourcevault-stdio": {
      "type": "stdio",
      "command": "node",
      "args": ["/ABS/PATH/TO/ResourceVault/apps/mcp/dist/cli.mjs", "--transport", "stdio"],
      "env": {
        "RV_API_BASE_URL": "http://127.0.0.1:3000",
        "RV_API_TOKEN": "${input:resourcevault-token}"
      }
    },
    "resourcevault-http": {
      "type": "http",
      "url": "http://127.0.0.1:3100/mcp",
      "headers": {
        "Authorization": "Bearer ${input:resourcevault-token}"
      }
    }
  }
}
```

### Windsurf / Cline

Add to `~/.codeium/windsurf/mcp_config.json` (Windsurf) or `cline_mcp_settings.json` (Cline):

```json
{
  "mcpServers": {
    "resourcevault": {
      "command": "node",
      "args": ["/ABS/PATH/TO/ResourceVault/apps/mcp/dist/cli.mjs", "--transport", "stdio"],
      "env": {
        "RV_API_BASE_URL": "http://127.0.0.1:3000",
        "RV_API_TOKEN": "rv_live_YOUR_SCOPED_TOKEN"
      }
    }
  }
}
```

### Self-Hosted Docker (`--profile mcp`) & Generic Streamable HTTP Clients

Start the full self-hosted stack with the optional MCP container enabled:

```bash
docker compose --profile mcp up -d --build
```

The `mcp` service (`infrastructure/docker/Dockerfile.mcp`):

- Runs as non-root `mcp:1001` on `node:22-alpine`.
- Connects internally over `rv_net` to `RV_API_BASE_URL=http://web:3000`.
- Binds strictly to `127.0.0.1:${MCP_HTTP_PORT:-3100}:3100` on the host.
- Passes Docker healthchecks against `GET http://127.0.0.1:3100/health`.

Verify liveness (no token required, zero private data returned):

```bash
curl http://127.0.0.1:3100/health
# {"status":"ok","service":"resourcevault-mcp","transport":"streamable-http"}
```

Connect from any TypeScript/Node client using the official SDK:

```ts
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const transport = new StreamableHTTPClientTransport(new URL("http://127.0.0.1:3100/mcp"), {
  requestInit: {
    headers: {
      Authorization: `Bearer ${process.env.RV_API_TOKEN}`,
    },
  },
});

const client = new Client({ name: "my-mcp-client", version: "1.0.0" });
await client.connect(transport);
const { tools } = await client.listTools();
console.log(tools.map((t) => t.name));
```

If exposing the Streamable HTTP MCP endpoint over HTTPS behind Caddy/Nginx, configure `MCP_ALLOWED_ORIGINS=https://your-client-origin.example` and always enforce TLS so Bearer tokens are never sent in plaintext over untrusted networks.

---

## 5. Complete 14-Tool Reference

All 14 tools set `openWorldHint: false` and return structured JSON text payloads (`isError: true` with sanitized error codes on failure).

| #   | Tool Name            | Required PAT Scope(s)                                                                                  | Annotations (`readOnly` / `destructive` / `idempotent`) | Purpose & Key Guardrails                                                                                                                                                            |
| --- | -------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `search_resources`   | `resources:read`                                                                                       | `true` / `false` / `true`                               | Ranked PostgreSQL FTS + `pg_trgm` search with filters (`q`, `view`, `collectionId`, `tagIds`, `resourceTypes`, `domain`, `sort`, `cursor`, `limit`).                                |
| 2   | `get_resource`       | `resources:read`                                                                                       | `true` / `false` / `true`                               | Fetches a full resource record by `resourceId` (UUID), including `version`, collections, tags, notes, and metadata.                                                                 |
| 3   | `list_collections`   | `collections:read`                                                                                     | `true` / `false` / `true`                               | Lists all workspace collections with hierarchy (`parentId`), counts, and versions.                                                                                                  |
| 4   | `list_tags`          | `tags:read`                                                                                            | `true` / `false` / `true`                               | Lists all workspace tags with slugs, tones/colors, and usage counts.                                                                                                                |
| 5   | `create_resource`    | `resources:write`                                                                                      | `false` / `false` / `false`                             | Creates any of the 17+ built-in or custom resource types (`title`, `resourceTypeSlug`, `http:`/`https:` `url`, `description`, `notes`, `collectionIds`, `tagIds`).                  |
| 6   | `create_note`        | `resources:write`                                                                                      | `false` / `false` / `false`                             | Ergonomic Markdown note creator (`title`, `content`, optional `description`, `collectionIds`, `tagIds`, `isFavorite`) using `resourceTypeSlug: "note"`.                             |
| 7   | `update_resource`    | `resources:write` (plus `resources:read` if `expectedVersion` omitted)                                 | `false` / `false` / `true`                              | Updates fields with optimistic concurrency (`expectedVersion`); stale versions return `409 VERSION_CONFLICT` with the current entity rather than overwriting.                       |
| 8   | `tag_resource`       | `resources:read`, `resources:write` (+ `tags:read`/`tags:write` if using tag names)                    | `false` / `false` / `true`                              | Adds/removes tags by ID or name (optionally creating missing tags when `createMissingTags: true`) with optimistic concurrency.                                                      |
| 9   | `manage_favorite`    | `resources:write`                                                                                      | `false` / `false` / `true`                              | Sets or toggles `isFavorite` on a resource via `POST /resources/:id/favorite`.                                                                                                      |
| 10  | `manage_collections` | `collections:write` (create/update/delete) or `resources:read` + `resources:write` (assign/remove/set) | `false` / **`true`** / `false`                          | Supports `action`: `"create"`, `"update"`, `"delete"`, `"add_resource"`, `"remove_resource"`, `"set_resource_collections"`. **`"delete"` requires elicitation or `confirm: true`**. |
| 11  | `archive_resource`   | `resources:write`                                                                                      | `false` / `false` / `true`                              | Archives (`isArchived: true`, default) or unarchives (`isArchived: false`) a resource.                                                                                              |
| 12  | `restore_resource`   | `resources:write`                                                                                      | `false` / `false` / `true`                              | Restores a trashed or archived resource back to the active library.                                                                                                                 |
| 13  | `trash_resource`     | `resources:write` (Trash) or `resources:delete` (`permanent: true`)                                    | `false` / **`true`** / `false`                          | Moves a resource to Trash (`permanent: false`) or permanently deletes it (`permanent: true`). **Refuses without MCP elicitation approval or explicit `confirm: true`**.             |
| 14  | `export_resources`   | `export:read`                                                                                          | `true` / `false` / `true`                               | Exports workspace resources as `json`, `csv`, or Netscape bookmark `html` with optional `view`, `collectionId`, `tagIds`, and `q` filters.                                          |

---

## 6. Troubleshooting & Security Checklist

### Troubleshooting

- **`401 Unauthorized` (`Missing or invalid Bearer API token`)**:
  - Confirm `RV_API_TOKEN` (stdio) or `Authorization: Bearer ...` (HTTP) starts with `rv_`, has no trailing newline/whitespace, and has not been revoked or expired.
- **`403 Forbidden` on HTTP `/mcp` (`FORBIDDEN_ORIGIN`)**:
  - Your client sent an `Origin` header not listed in `MCP_ALLOWED_ORIGINS`. Add the client's exact origin (e.g., `MCP_ALLOWED_ORIGINS=https://vault.example.com,http://localhost:*`).
- **`403 Forbidden` from a tool call**:
  - Check both the PAT's `scopes` AND the token owner's current workspace role (`EffectivePermissions = Role ∩ Scopes`). Remember a `viewer` role overrides write scopes at runtime.
  - Ensure `workspaceId` (if supplied) matches the workspace pinned to the PAT.
- **`409 VERSION_CONFLICT` on `update_resource` / `tag_resource`**:
  - Another session or user updated the resource concurrently. Call `get_resource` to inspect the latest version and retry with the updated `expectedVersion`.
- **`stdio` client fails to parse JSON-RPC frames**:
  - Ensure no wrapper script writes banners to `stdout`. ResourceVault's MCP server writes diagnostics strictly to `stderr`.
- **Docker `mcp` container reports `unhealthy`**:
  - Confirm `web` is healthy (`docker compose ps`) and inspect logs via `docker compose --profile mcp logs mcp`.

### Pre-Deployment Security Checklist

- [ ] Use **Read-Only** PATs for exploratory AI assistants; grant `resources:write` / `resources:delete` only when needed.
- [ ] Set `expiresInDays` on every PAT and name tokens by client/device for fast revocation.
- [ ] Never commit PATs into `.cursor/mcp.json`, `.vscode/mcp.json`, or `.env` files in Git.
- [ ] Keep `MCP_HTTP_HOST=127.0.0.1` (or Docker `127.0.0.1:3100:3100`) unless fronted by a TLS reverse proxy with strict `MCP_ALLOWED_ORIGINS`.
- [ ] Periodically review `audit_logs` filtered by `actor_type = 'mcp'` to verify automated tool activity.
