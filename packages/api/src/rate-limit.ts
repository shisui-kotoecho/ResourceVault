import { getServerEnv } from "@rv/config";
import { type Database, getDatabase, lt, schema, sql } from "@rv/database";
import { ApiServiceError } from "./errors";

export interface RateLimitPolicy {
  readonly name: string;
  readonly maxRequests: number;
  readonly windowMs: number;
}

export interface RateLimitDecision {
  readonly allowed: boolean;
  readonly limit: number;
  readonly remaining: number;
  readonly resetAtMs: number;
  readonly retryAfterSeconds: number;
}

/**
 * Failure policy when PostgreSQL cannot be reached during a rate-limit operation:
 * - `"fallback"` (default): logs a warning and degrades safely to a process-local
 *   `InMemorySlidingWindowRateLimiter` so requests stay throttled without causing a full outage.
 * - `"fail-closed"`: rejects requests with HTTP 503 (`SERVICE_UNAVAILABLE`) for strict enforcement.
 */
export type RateLimitDbFailureMode = "fallback" | "fail-closed";

/**
 * Pluggable zero-Redis rate limiter interface (ADR-006).
 * Ships with both `PostgresSlidingWindowRateLimiter` (atomic, multi-instance shared default
 * whenever PostgreSQL is configured) and `InMemorySlidingWindowRateLimiter` (single-process /
 * fallback / unit-test backend).
 */
export interface RateLimiter {
  consume(key: string, policy: RateLimitPolicy): Promise<RateLimitDecision>;
  check?(key: string, policy: RateLimitPolicy): Promise<RateLimitDecision>;
  cleanupExpired?(): Promise<number>;
  reset?(): void;
}

export const RATE_LIMIT_POLICIES = {
  auth: {
    name: "auth",
    maxRequests: 30,
    windowMs: 60_000,
  },
  failedAuth: {
    name: "failed_auth",
    maxRequests: 30,
    windowMs: 60_000,
  },
  apiRead: {
    name: "api_read",
    maxRequests: 300,
    windowMs: 60_000,
  },
  apiWrite: {
    name: "api_write",
    maxRequests: 120,
    windowMs: 60_000,
  },
  upload: {
    name: "upload",
    maxRequests: 30,
    windowMs: 60_000,
  },
  metadataFetch: {
    name: "metadata_fetch",
    maxRequests: 30,
    windowMs: 60_000,
  },
  importExport: {
    name: "import_export",
    maxRequests: 15,
    windowMs: 60_000,
  },
} as const satisfies Record<string, RateLimitPolicy>;

export type RateLimitPolicyName = keyof typeof RATE_LIMIT_POLICIES;

/**
 * Resolves a named rate-limit policy with optional environment overrides
 * (`RATE_LIMIT_WINDOW_MS`, `RATE_LIMIT_*_MAX`) while preserving safe defaults.
 */
export function getConfiguredRateLimitPolicy(policyName: RateLimitPolicyName): RateLimitPolicy {
  const base = RATE_LIMIT_POLICIES[policyName];
  try {
    const env = getServerEnv();
    const windowMs = env.RATE_LIMIT_WINDOW_MS;
    switch (policyName) {
      case "auth":
        return { name: base.name, maxRequests: env.RATE_LIMIT_AUTH_MAX, windowMs };
      case "failedAuth":
        return { name: base.name, maxRequests: env.RATE_LIMIT_FAILED_AUTH_MAX, windowMs };
      case "apiRead":
        return { name: base.name, maxRequests: env.RATE_LIMIT_API_READ_MAX, windowMs };
      case "apiWrite":
        return { name: base.name, maxRequests: env.RATE_LIMIT_API_WRITE_MAX, windowMs };
      case "upload":
        return { name: base.name, maxRequests: env.RATE_LIMIT_UPLOAD_MAX, windowMs };
      case "metadataFetch":
        return { name: base.name, maxRequests: env.RATE_LIMIT_METADATA_MAX, windowMs };
      case "importExport":
        return { name: base.name, maxRequests: env.RATE_LIMIT_IMPORT_EXPORT_MAX, windowMs };
    }
  } catch {
    return base;
  }
}

export interface InMemoryRateLimiterOptions {
  readonly maxTrackedKeys?: number;
  readonly now?: () => number;
}

const DEFAULT_MAX_TRACKED_KEYS = 10_000;

/**
 * Exact sliding-window in-memory rate limiter with bounded key cardinality
 * to prevent memory exhaustion under key-rotation abuse.
 */
export class InMemorySlidingWindowRateLimiter implements RateLimiter {
  private readonly buckets = new Map<string, number[]>();
  private readonly maxTrackedKeys: number;
  private readonly now: () => number;

  constructor(options: InMemoryRateLimiterOptions = {}) {
    this.maxTrackedKeys = options.maxTrackedKeys ?? DEFAULT_MAX_TRACKED_KEYS;
    this.now = options.now ?? (() => Date.now());
  }

  async check(key: string, policy: RateLimitPolicy): Promise<RateLimitDecision> {
    const currentMs = this.now();
    const windowStart = currentMs - policy.windowMs;
    const bucketKey = `${policy.name}:${key}`;
    const existing = this.buckets.get(bucketKey);
    const active = existing ? existing.filter((ts) => ts > windowStart) : [];
    const oldest = active[0] ?? currentMs;
    const resetAtMs = oldest + policy.windowMs;

    if (active.length >= policy.maxRequests) {
      return {
        allowed: false,
        limit: policy.maxRequests,
        remaining: 0,
        resetAtMs,
        retryAfterSeconds: Math.max(1, Math.ceil((resetAtMs - currentMs) / 1000)),
      };
    }

    return {
      allowed: true,
      limit: policy.maxRequests,
      remaining: Math.max(0, policy.maxRequests - active.length),
      resetAtMs,
      retryAfterSeconds: 0,
    };
  }

  async consume(key: string, policy: RateLimitPolicy): Promise<RateLimitDecision> {
    const currentMs = this.now();
    const windowStart = currentMs - policy.windowMs;
    const bucketKey = `${policy.name}:${key}`;

    const existing = this.buckets.get(bucketKey);
    const active = existing ? existing.filter((ts) => ts > windowStart) : [];

    if (active.length >= policy.maxRequests) {
      // Refresh LRU insertion order
      this.buckets.delete(bucketKey);
      this.buckets.set(bucketKey, active);

      const oldest = active[0] ?? currentMs;
      const resetAtMs = oldest + policy.windowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((resetAtMs - currentMs) / 1000));

      return {
        allowed: false,
        limit: policy.maxRequests,
        remaining: 0,
        resetAtMs,
        retryAfterSeconds,
      };
    }

    active.push(currentMs);
    this.buckets.delete(bucketKey);
    this.buckets.set(bucketKey, active);
    this.evictIfNeeded(currentMs);

    const oldest = active[0] ?? currentMs;
    const resetAtMs = oldest + policy.windowMs;

    return {
      allowed: true,
      limit: policy.maxRequests,
      remaining: Math.max(0, policy.maxRequests - active.length),
      resetAtMs,
      retryAfterSeconds: 0,
    };
  }

  reset(): void {
    this.buckets.clear();
  }

  get trackedKeyCount(): number {
    return this.buckets.size;
  }

  private evictIfNeeded(currentMs: number): void {
    if (this.buckets.size <= this.maxTrackedKeys) {
      return;
    }

    // First evict expired buckets (> 10 minutes stale)
    const staleCutoff = currentMs - 10 * 60_000;
    for (const [key, timestamps] of this.buckets) {
      const latest = timestamps[timestamps.length - 1] ?? 0;
      if (latest < staleCutoff) {
        this.buckets.delete(key);
      }
      if (this.buckets.size <= this.maxTrackedKeys) {
        return;
      }
    }

    // Fall back to oldest-touched FIFO eviction
    while (this.buckets.size > this.maxTrackedKeys) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.buckets.delete(oldestKey);
    }
  }
}

export interface PostgresRateLimiterOptions {
  readonly db?: Database;
  /** Optional deterministic clock override for tests; defaults to PostgreSQL server `now()`. */
  readonly now?: () => number;
  /** Interval between automatic background expired-row cleanups (ms). Default: 60_000. */
  readonly cleanupIntervalMs?: number;
  /** Failure strategy when PostgreSQL is unreachable. Default: `"fallback"`. */
  readonly failureMode?: RateLimitDbFailureMode;
  /** Optional custom in-memory fallback instance used when `failureMode === "fallback"`. */
  readonly fallbackLimiter?: InMemorySlidingWindowRateLimiter;
  /** Optional error logger hook (defaults to `console.warn`). */
  readonly onDbError?: (error: unknown, operation: "consume" | "check" | "cleanup") => void;
}

interface RateLimitRow {
  readonly hit_count: number | string;
  readonly prev_window_count: number | string;
  readonly window_start_ms: number | string;
  readonly expires_at_ms?: number | string;
  readonly now_ms: number | string;
}

function extractQueryRows(result: unknown): readonly RateLimitRow[] {
  if (Array.isArray(result)) {
    return result as RateLimitRow[];
  }
  if (result && typeof result === "object" && "rows" in result) {
    const rows = (result as { rows?: unknown }).rows;
    if (Array.isArray(rows)) {
      return rows as RateLimitRow[];
    }
  }
  return [];
}

function computeSlidingStats(
  row: RateLimitRow,
  policy: RateLimitPolicy,
): {
  readonly nowMs: number;
  readonly curWinMs: number;
  readonly effCurr: number;
  readonly effPrev: number;
  readonly effectiveCount: number;
  readonly resetAtMs: number;
} {
  const nowMs = Number(row.now_ms);
  const windowMs = policy.windowMs;
  const curWinMs = Math.floor(nowMs / windowMs) * windowMs;
  const prevWinMs = curWinMs - windowMs;
  const rowWinMs = Number(row.window_start_ms);
  const rowHits = Number(row.hit_count);
  const rowPrev = Number(row.prev_window_count);

  let effCurr = 0;
  let effPrev = 0;
  if (rowWinMs === curWinMs) {
    effCurr = rowHits;
    effPrev = rowPrev;
  } else if (rowWinMs === prevWinMs) {
    effCurr = 0;
    effPrev = rowHits;
  }

  const elapsedMs = Math.max(0, Math.min(windowMs, nowMs - curWinMs));
  const prevWeight = (windowMs - elapsedMs) / windowMs;
  const effectiveCount = effCurr + Math.floor(effPrev * prevWeight);

  let resetAtMs = curWinMs + windowMs;
  if (effectiveCount >= policy.maxRequests && effCurr < policy.maxRequests && effPrev > 0) {
    const neededWeightBelow = (policy.maxRequests - effCurr) / effPrev;
    const unlockOffset = Math.floor(windowMs * (1 - neededWeightBelow)) + 1;
    resetAtMs = Math.max(nowMs + 1, Math.min(curWinMs + windowMs, curWinMs + unlockOffset));
  }

  return { nowMs, curWinMs, effCurr, effPrev, effectiveCount, resetAtMs };
}

/**
 * Zero-Redis PostgreSQL-backed sliding-window counter rate limiter (ADR-006).
 *
 * Uses a single atomic `INSERT ... ON CONFLICT (bucket_key) DO UPDATE ... WHERE (...) RETURNING`
 * statement anchored to PostgreSQL's shared clock (`now()`), ensuring strict multi-instance
 * consistency under concurrent load without external Redis infrastructure.
 */
export class PostgresSlidingWindowRateLimiter implements RateLimiter {
  private readonly explicitDb?: Database;
  private readonly customNow?: () => number;
  private readonly cleanupIntervalMs: number;
  private readonly failureMode: RateLimitDbFailureMode;
  private readonly fallbackLimiter: InMemorySlidingWindowRateLimiter;
  private readonly onDbError: (error: unknown, operation: "consume" | "check" | "cleanup") => void;
  private lastCleanupAtMs = 0;
  private cleanupInFlight = false;

  constructor(options: PostgresRateLimiterOptions = {}) {
    this.explicitDb = options.db;
    this.customNow = options.now;
    this.cleanupIntervalMs = options.cleanupIntervalMs ?? 60_000;
    this.failureMode = options.failureMode ?? "fallback";
    this.fallbackLimiter =
      options.fallbackLimiter ??
      new InMemorySlidingWindowRateLimiter(options.now ? { now: options.now } : {});
    this.onDbError =
      options.onDbError ??
      ((error, operation) => {
        const message = error instanceof Error ? error.message : String(error);
        console.warn(
          `[rate-limit:postgres] ${operation} failed (mode=${this.failureMode}): ${message}`,
        );
      });
  }

  private resolveDb(): Database {
    return this.explicitDb ?? getDatabase();
  }

  private getNowSqlExpr() {
    if (this.customNow) {
      const overrideMs = Math.floor(this.customNow());
      return sql`${overrideMs}::bigint`;
    }
    return sql`FLOOR(EXTRACT(EPOCH FROM now()) * 1000)::bigint`;
  }

  private maybeTriggerExpiredCleanup(referenceNowMs: number): void {
    if (this.cleanupIntervalMs <= 0 || this.cleanupInFlight) {
      return;
    }
    if (referenceNowMs - this.lastCleanupAtMs < this.cleanupIntervalMs) {
      return;
    }
    this.lastCleanupAtMs = referenceNowMs;
    this.cleanupInFlight = true;
    void this.cleanupExpired(referenceNowMs)
      .catch((error) => {
        this.onDbError(error, "cleanup");
      })
      .finally(() => {
        this.cleanupInFlight = false;
      });
  }

  async cleanupExpired(referenceNowMs?: number): Promise<number> {
    const db = this.resolveDb();
    const cutoffMs =
      referenceNowMs !== undefined
        ? Math.floor(referenceNowMs)
        : this.customNow
          ? Math.floor(this.customNow())
          : Date.now();
    const deleted = await db
      .delete(schema.rateLimitBuckets)
      .where(lt(schema.rateLimitBuckets.expiresAtMs, cutoffMs))
      .returning({ bucketKey: schema.rateLimitBuckets.bucketKey });
    return deleted.length;
  }

  async check(key: string, policy: RateLimitPolicy): Promise<RateLimitDecision> {
    if (policy.maxRequests <= 0) {
      const nowMs = this.customNow ? this.customNow() : Date.now();
      return {
        allowed: false,
        limit: 0,
        remaining: 0,
        resetAtMs: nowMs + policy.windowMs,
        retryAfterSeconds: Math.max(1, Math.ceil(policy.windowMs / 1000)),
      };
    }

    const bucketKey = `${policy.name}:${key}`;
    try {
      const db = this.resolveDb();
      const nowExpr = this.getNowSqlExpr();
      const result = await db.execute(sql`
        SELECT
          "hit_count",
          "prev_window_count",
          "window_start_ms",
          "expires_at_ms",
          ${nowExpr} AS "now_ms"
        FROM "rate_limit_buckets"
        WHERE "bucket_key" = ${bucketKey}
        LIMIT 1
      `);
      const rows = extractQueryRows(result);
      const row = rows[0];
      if (!row) {
        const nowMs = this.customNow ? this.customNow() : Date.now();
        return {
          allowed: true,
          limit: policy.maxRequests,
          remaining: policy.maxRequests,
          resetAtMs: (Math.floor(nowMs / policy.windowMs) + 1) * policy.windowMs,
          retryAfterSeconds: 0,
        };
      }

      const stats = computeSlidingStats(row, policy);
      if (stats.effectiveCount >= policy.maxRequests) {
        return {
          allowed: false,
          limit: policy.maxRequests,
          remaining: 0,
          resetAtMs: stats.resetAtMs,
          retryAfterSeconds: Math.max(1, Math.ceil((stats.resetAtMs - stats.nowMs) / 1000)),
        };
      }

      return {
        allowed: true,
        limit: policy.maxRequests,
        remaining: Math.max(0, policy.maxRequests - stats.effectiveCount),
        resetAtMs: stats.resetAtMs,
        retryAfterSeconds: 0,
      };
    } catch (error) {
      this.onDbError(error, "check");
      if (this.failureMode === "fail-closed") {
        throw new ApiServiceError(
          "SERVICE_UNAVAILABLE",
          "Rate limiter store is temporarily unavailable. Please retry shortly.",
        );
      }
      return this.fallbackLimiter.check(key, policy);
    }
  }

  async consume(key: string, policy: RateLimitPolicy): Promise<RateLimitDecision> {
    if (policy.maxRequests <= 0) {
      const nowMs = this.customNow ? this.customNow() : Date.now();
      return {
        allowed: false,
        limit: 0,
        remaining: 0,
        resetAtMs: nowMs + policy.windowMs,
        retryAfterSeconds: Math.max(1, Math.ceil(policy.windowMs / 1000)),
      };
    }

    const bucketKey = `${policy.name}:${key}`;
    const windowMs = Math.max(1000, Math.floor(policy.windowMs));
    const maxRequests = Math.floor(policy.maxRequests);

    try {
      const db = this.resolveDb();
      const nowExpr = this.getNowSqlExpr();

      // Single atomic row-locked sliding-window counter upsert.
      // When effectiveCount < maxRequests, the row is inserted or incremented and returned.
      // When effectiveCount >= maxRequests, WHERE evaluates false and 0 rows are returned
      // without mutating counters or allowing concurrent bursts through.
      const upsertResult = await db.execute(sql`
        WITH params AS (
          SELECT
            ${nowExpr} AS now_ms,
            ${windowMs}::bigint AS win_ms
        ),
        calc AS (
          SELECT
            now_ms,
            win_ms,
            (now_ms / win_ms) * win_ms AS cur_win,
            ((now_ms / win_ms) * win_ms) + (win_ms * 2) AS exp_at
          FROM params
        )
        INSERT INTO "rate_limit_buckets" (
          "bucket_key",
          "window_start_ms",
          "expires_at_ms",
          "hit_count",
          "prev_window_count",
          "updated_at"
        )
        SELECT
          ${bucketKey},
          calc.cur_win,
          calc.exp_at,
          1,
          0,
          now()
        FROM calc
        ON CONFLICT ("bucket_key") DO UPDATE SET
          "prev_window_count" = CASE
            WHEN "rate_limit_buckets"."window_start_ms" = EXCLUDED."window_start_ms"
              THEN "rate_limit_buckets"."prev_window_count"
            WHEN "rate_limit_buckets"."window_start_ms" = (EXCLUDED."window_start_ms" - ${windowMs}::bigint)
              THEN "rate_limit_buckets"."hit_count"
            ELSE 0
          END,
          "hit_count" = CASE
            WHEN "rate_limit_buckets"."window_start_ms" = EXCLUDED."window_start_ms"
              THEN "rate_limit_buckets"."hit_count" + 1
            ELSE 1
          END,
          "window_start_ms" = EXCLUDED."window_start_ms",
          "expires_at_ms" = EXCLUDED."expires_at_ms",
          "updated_at" = now()
        WHERE (
          (CASE
            WHEN "rate_limit_buckets"."window_start_ms" = EXCLUDED."window_start_ms"
              THEN "rate_limit_buckets"."hit_count"
            ELSE 0
          END)
          + FLOOR(
            (CASE
              WHEN "rate_limit_buckets"."window_start_ms" = EXCLUDED."window_start_ms"
                THEN "rate_limit_buckets"."prev_window_count"
              WHEN "rate_limit_buckets"."window_start_ms" = (EXCLUDED."window_start_ms" - ${windowMs}::bigint)
                THEN "rate_limit_buckets"."hit_count"
              ELSE 0
            END)::double precision
            * GREATEST(
              0.0::double precision,
              LEAST(
                1.0::double precision,
                (${windowMs}::bigint - (${nowExpr} - EXCLUDED."window_start_ms"))::double precision
                  / ${windowMs}::double precision
              )
            )
          )::integer
        ) < ${maxRequests}::integer
        RETURNING
          "hit_count",
          "prev_window_count",
          "window_start_ms",
          "expires_at_ms",
          ${nowExpr} AS "now_ms"
      `);

      const updatedRows = extractQueryRows(upsertResult);
      const updated = updatedRows[0];
      if (updated) {
        const stats = computeSlidingStats(updated, policy);
        this.maybeTriggerExpiredCleanup(stats.nowMs);
        return {
          allowed: true,
          limit: maxRequests,
          remaining: Math.max(0, maxRequests - stats.effectiveCount),
          resetAtMs: stats.curWinMs + windowMs,
          retryAfterSeconds: 0,
        };
      }

      // Limit reached: read current bucket state to return accurate Retry-After metadata.
      const inspectResult = await db.execute(sql`
        SELECT
          "hit_count",
          "prev_window_count",
          "window_start_ms",
          "expires_at_ms",
          ${nowExpr} AS "now_ms"
        FROM "rate_limit_buckets"
        WHERE "bucket_key" = ${bucketKey}
        LIMIT 1
      `);
      const inspected = extractQueryRows(inspectResult)[0];
      if (inspected) {
        const stats = computeSlidingStats(inspected, policy);
        this.maybeTriggerExpiredCleanup(stats.nowMs);
        return {
          allowed: false,
          limit: maxRequests,
          remaining: 0,
          resetAtMs: stats.resetAtMs,
          retryAfterSeconds: Math.max(1, Math.ceil((stats.resetAtMs - stats.nowMs) / 1000)),
        };
      }

      const fallbackNowMs = this.customNow ? this.customNow() : Date.now();
      return {
        allowed: false,
        limit: maxRequests,
        remaining: 0,
        resetAtMs: fallbackNowMs + 1000,
        retryAfterSeconds: 1,
      };
    } catch (error) {
      this.onDbError(error, "consume");
      if (this.failureMode === "fail-closed") {
        throw new ApiServiceError(
          "SERVICE_UNAVAILABLE",
          "Rate limiter store is temporarily unavailable. Please retry shortly.",
        );
      }
      return this.fallbackLimiter.consume(key, policy);
    }
  }

  reset(): void {
    this.fallbackLimiter.reset();
    this.lastCleanupAtMs = 0;
  }
}

let defaultRateLimiter: RateLimiter | null = null;

function createDefaultRateLimiter(): RateLimiter {
  let backend: "auto" | "postgres" | "memory" = "auto";
  let failureMode: RateLimitDbFailureMode = "fallback";
  let hasDatabaseUrl = Boolean(process.env.DATABASE_URL?.trim());
  let isProduction = process.env.NODE_ENV === "production";

  try {
    const env = getServerEnv();
    backend = env.RATE_LIMIT_BACKEND;
    failureMode = env.RATE_LIMIT_DB_FAILURE_MODE;
    hasDatabaseUrl = Boolean(env.DATABASE_URL);
    isProduction = env.NODE_ENV === "production";
  } catch {
    // Allow isolated non-env unit tests to resolve cleanly without crashing
  }

  if (backend === "memory") {
    return new InMemorySlidingWindowRateLimiter();
  }

  if (backend === "postgres" || (backend === "auto" && (hasDatabaseUrl || isProduction))) {
    return new PostgresSlidingWindowRateLimiter({ failureMode });
  }

  return new InMemorySlidingWindowRateLimiter();
}

export function getDefaultRateLimiter(): RateLimiter {
  if (!defaultRateLimiter) {
    defaultRateLimiter = createDefaultRateLimiter();
  }
  return defaultRateLimiter;
}

export function setDefaultRateLimiter(limiter: RateLimiter | null): void {
  defaultRateLimiter = limiter;
}

export function resetDefaultRateLimiter(): void {
  defaultRateLimiter?.reset?.();
  defaultRateLimiter = null;
}

export async function assertRateLimitNotExhausted(
  key: string,
  policy: RateLimitPolicy,
  limiter: RateLimiter = getDefaultRateLimiter(),
): Promise<void> {
  if (!limiter.check) {
    return;
  }
  const decision = await limiter.check(key, policy);
  if (!decision.allowed) {
    throw new ApiServiceError("RATE_LIMITED", "Too many requests. Please retry later.", {
      limit: decision.limit,
      retryAfterSeconds: decision.retryAfterSeconds,
      resetAt: new Date(decision.resetAtMs).toISOString(),
    });
  }
}

export async function enforceRateLimit(
  key: string,
  policy: RateLimitPolicy,
  limiter: RateLimiter = getDefaultRateLimiter(),
): Promise<RateLimitDecision> {
  const decision = await limiter.consume(key, policy);
  if (!decision.allowed) {
    throw new ApiServiceError("RATE_LIMITED", "Too many requests. Please retry later.", {
      limit: decision.limit,
      retryAfterSeconds: decision.retryAfterSeconds,
      resetAt: new Date(decision.resetAtMs).toISOString(),
    });
  }
  return decision;
}
