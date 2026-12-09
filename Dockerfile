# syntax=docker/dockerfile:1.7
# Multi-stage production Dockerfile for ResourceVault Web (Next.js standalone)
# Works identically on personal self-hosted servers and public cloud container platforms.
# Base pinned to Node 22 LTS Alpine with non-root execution.

FROM node:22-alpine AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable && corepack prepare pnpm@12.23.0 --activate

FROM base AS deps
WORKDIR /app
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* turbo.json ./
COPY apps/web/package.json apps/web/package.json
COPY apps/mcp/package.json apps/mcp/package.json
COPY apps/extension/package.json apps/extension/package.json
COPY packages/types/package.json packages/types/package.json
COPY packages/config/package.json packages/config/package.json
COPY packages/validation/package.json packages/validation/package.json
COPY packages/database/package.json packages/database/package.json
COPY packages/storage/package.json packages/storage/package.json
COPY packages/auth/package.json packages/auth/package.json
COPY packages/api/package.json packages/api/package.json
COPY packages/ui/package.json packages/ui/package.json
COPY packages/mcp-core/package.json packages/mcp-core/package.json
RUN pnpm install --frozen-lockfile

FROM deps AS builder
WORKDIR /app
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter @rv/web build \
  && pnpm --filter @rv/database db:build-init

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"
ENV STORAGE_PROVIDER=local
ENV STORAGE_LOCAL_PATH=/data/storage
ENV RV_MIGRATIONS_DIR=/app/migrations
ENV AUTO_MIGRATE=true
ENV AUTO_SEED=true

RUN addgroup --system --gid 1001 nodejs \
  && adduser --system --uid 1001 nextjs \
  && mkdir -p /data/storage /app/scripts /app/migrations \
  && chown -R nextjs:nodejs /data/storage /app/scripts /app/migrations

COPY --from=builder --chown=nextjs:nodejs /app/apps/web/public ./apps/web/public
COPY --from=builder --chown=nextjs:nodejs /app/apps/web/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=builder --chown=nextjs:nodejs /app/packages/database/dist/db-init.mjs ./scripts/db-init.mjs
COPY --from=builder --chown=nextjs:nodejs /app/packages/database/migrations ./migrations
COPY --from=builder --chown=nextjs:nodejs /app/infrastructure/docker/entrypoint.sh ./scripts/entrypoint.sh

RUN sed -i 's/\r$//' /app/scripts/entrypoint.sh \
  && chmod +x /app/scripts/entrypoint.sh

USER nextjs
EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=25s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health/ready').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/app/scripts/entrypoint.sh"]
