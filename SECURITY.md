# Security Policy

## Supported Versions

ResourceVault is currently in **pre-1.0 public preview (`v0.1.x`)**. Security fixes are applied to the latest `0.1.x` release on `main`.

| Version   | Supported | Deployment Notes                                                                 |
| --------- | --------- | -------------------------------------------------------------------------------- |
| `0.1.x`   | Yes       | Recommended for local & private self-hosted deployments; use proxy rate limiting |
| `< 0.1.0` | No        | Pre-release development snapshots                                                |

> **Pre-1.0 Internet Exposure Notice:** Built-in application-level HTTP rate limiting is scheduled before `v1.0.0`. Until then, if you expose ResourceVault to the public internet, enforce request rate limiting at your reverse proxy (Caddy, Nginx, Traefik, or Cloudflare).

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues, discussions, or pull requests.

Use **GitHub Private Vulnerability Reporting (Security Advisories)** for this repository with:

- A clear description of the vulnerability and affected component (`apps/web`, `packages/auth`, `packages/api`, `packages/storage`, `apps/mcp`, `apps/extension`, or Docker/scripts)
- Steps to reproduce or a minimal proof of concept
- Potential security impact (e.g., cross-tenant IDOR, auth bypass, XSS, CSRF, SSRF, token exposure, path traversal, DNS rebinding)

### Response Timeline

- **Acknowledgement**: Within 48 hours
- **Initial triage & severity assessment**: Within 5 business days
- **Coordinated patch & advisory**: Expedited release (`v0.x.y+1` / `v1.x.y+1`) for High and Critical findings

## Security Architecture & Verified Invariants

ResourceVault enforces defense-in-depth controls documented in [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md) and tested continuously in CI:

- **Authentication & Isolation**: Server-derived `ActorContext` (never trusting client `userId`/`workspaceId`), 4-role RBAC + runtime `Role ∩ TokenScopes` intersection, SHA-256 hashed workspace-pinned PATs (`rv_live_...`), same-origin CSRF checks on cookie mutations, and cross-workspace PostgreSQL triggers.
- **Input & Rendering Safety**: Zod v4 validation, strict `http:`/`https:` URL allowlist, parameterized Drizzle ORM queries, OWASP CSV formula neutralization, strict HTTP security headers, and zero `innerHTML` in the browser extension.
- **MCP & Extension Hardening**: Strict HTTP-only `/api/v1/*` boundary (zero DB imports), mandatory upstream PAT preflight verification (`401`) and `Origin` DNS-rebinding protection (`403`) on Streamable HTTP MCP, destructive confirmation/elicitation guards, zero password storage (`storage.local`-only PATs) and portless dynamic `optional_host_permissions` in the browser extension.
- **Audit Trail**: Append-only `audit_logs` recording `actor_type` (`web` / `mcp` / `extension` / `api_token`) and `api_token_id` on sensitive and mutating actions.
