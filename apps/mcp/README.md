# `@rv/mcp` — ResourceVault MCP Server

Standalone Model Context Protocol (MCP) server for [ResourceVault](../../README.md), supporting both **`stdio`** (local desktop/IDE clients) and stateless **`streamable-http`** (`POST /mcp` + `GET /health`) transports.

> **Architectural Boundary**: `@rv/mcp` communicates **exclusively** with ResourceVault over authenticated HTTP (`/api/v1/*`) using scoped Personal Access Tokens (`Authorization: Bearer rv_...` + `X-RV-Client: mcp`). It never connects to PostgreSQL or imports `@rv/database`, `@rv/auth`, `@rv/storage`, or `@rv/api`.

## Quick Start

```bash
# Build the standalone Node 22 CLI bundle (apps/mcp/dist/cli.mjs)
pnpm --filter @rv/mcp build

# Run over stdio (Claude Desktop, Cursor, VS Code, Windsurf, Cline)
RV_API_BASE_URL=http://127.0.0.1:3000 \
RV_API_TOKEN=rv_live_your_scoped_token \
node apps/mcp/dist/cli.mjs --transport stdio

# Run over Streamable HTTP (binds 127.0.0.1:3100 by default)
RV_API_BASE_URL=http://127.0.0.1:3000 \
node apps/mcp/dist/cli.mjs --transport http
```

### Docker Compose (`--profile mcp`)

```bash
docker compose --profile mcp up -d --build
curl http://127.0.0.1:3100/health
```

## CLI Options

```text
resourcevault-mcp [options]
  -t, --transport <mode>   "stdio" (default) or "http" ("streamable-http")
      --host <host>        HTTP bind host (default: MCP_HTTP_HOST or 127.0.0.1)
      --port <port>        HTTP bind port (default: MCP_HTTP_PORT or 3100)
      --api-url <url>      ResourceVault API URL (default: RV_API_BASE_URL or http://127.0.0.1:3000)
  -v, --version            Show version
  -h, --help               Show help
```

## HTTP Security Controls (`--transport http`)

- **Per-request Bearer authentication**: Every `/mcp` request requires `Authorization: Bearer rv_...` (>= 16 chars) or receives `401 Unauthorized` before touching MCP handlers. Each request gets an isolated server instance bound strictly to that caller's token.
- **DNS-rebinding protection**: Whenever an `Origin` header is present on `/mcp`, it is validated against `MCP_ALLOWED_ORIGINS` (defaulting to `APP_URL` + loopback `localhost` / `127.0.0.1` / `[::1]`). Mismatches return `403 Forbidden`.
- **Body cap**: Enforces a 1 MiB maximum POST payload (`413 Payload Too Large`).
- **Health endpoint**: `GET /health` returns `{ status: "ok", service: "resourcevault-mcp", transport: "streamable-http" }` with zero private data.

## Full Documentation

See [`docs/mcp/MCP_GUIDE.md`](../../docs/mcp/MCP_GUIDE.md) for PAT generation/revocation, least-privilege presets, copy-paste client configs (Claude Desktop, Cursor, VS Code, Windsurf/Cline, Streamable HTTP), the complete 14-tool reference table, and troubleshooting.
