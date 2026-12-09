# Infrastructure Assets

- `infrastructure/docker/` — Container startup entrypoint (`entrypoint.sh` running automated migrations/seed + storage writability check) and zero-cost HTTPS `Caddyfile.example`.
- `infrastructure/compose/` — Production Compose overlay (`docker-compose.prod.yml` removing host DB exposure, adding log rotation, `TRUST_PROXY=true`, and optional `--profile proxy` Caddy TLS).
- `infrastructure/scripts/` — Verified PostgreSQL + storage backup/restore scripts (`backup.sh`, `restore.sh`, `backup.ps1`, `restore.ps1`) and clean-environment installer test (`verify-clean-install.ts` via `pnpm verify:clean`).

See [`docs/deployment/SELF_HOSTING.md`](../docs/deployment/SELF_HOSTING.md) for complete deployment, backup, restore, and upgrade runbooks.
