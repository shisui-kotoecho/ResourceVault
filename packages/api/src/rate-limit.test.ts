import { resetServerEnvCache } from "@rv/config";
import { type Database, schema } from "@rv/database";
import { createTestDatabase, type TestDatabaseHandle } from "@rv/database/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ApiServiceError } from "./errors";
import {
  assertRateLimitNotExhausted,
  enforceRateLimit,
  getConfiguredRateLimitPolicy,
  InMemorySlidingWindowRateLimiter,
  PostgresSlidingWindowRateLimiter,
  RATE_LIMIT_POLICIES,
  type RateLimitPolicy,
} from "./rate-limit";

describe("InMemorySlidingWindowRateLimiter", () => {
  it("allows requests within the window and blocks with retryAfterSeconds once exceeded", async () => {
    let now = 1_000_000;
    const limiter = new InMemorySlidingWindowRateLimiter({ now: () => now });
    const policy: RateLimitPolicy = { name: "test", maxRequests: 3, windowMs: 10_000 };

    const d1 = await limiter.consume("user:1", policy);
    expect(d1.allowed).toBe(true);
    expect(d1.remaining).toBe(2);

    now += 1_000;
    const d2 = await limiter.consume("user:1", policy);
    expect(d2.allowed).toBe(true);
    expect(d2.remaining).toBe(1);

    now += 1_000;
    const d3 = await limiter.consume("user:1", policy);
    expect(d3.allowed).toBe(true);
    expect(d3.remaining).toBe(0);

    // 4th request inside 10s window is blocked
    now += 500;
    const d4 = await limiter.consume("user:1", policy);
    expect(d4.allowed).toBe(false);
    expect(d4.remaining).toBe(0);
    expect(d4.retryAfterSeconds).toBe(8);

    // Different key is isolated
    const other = await limiter.consume("user:2", policy);
    expect(other.allowed).toBe(true);

    // Advance past oldest timestamp -> slot frees up
    now = 1_010_001;
    const d5 = await limiter.consume("user:1", policy);
    expect(d5.allowed).toBe(true);
    expect(d5.remaining).toBe(0);
  });

  it("throws ApiServiceError(RATE_LIMITED, 429) from enforceRateLimit", async () => {
    const limiter = new InMemorySlidingWindowRateLimiter();
    const policy: RateLimitPolicy = { name: "auth_test", maxRequests: 1, windowMs: 60_000 };

    await enforceRateLimit("ip:127.0.0.1", policy, limiter);

    await expect(enforceRateLimit("ip:127.0.0.1", policy, limiter)).rejects.toMatchObject({
      name: "ApiServiceError",
      code: "RATE_LIMITED",
      statusCode: 429,
    } satisfies Partial<ApiServiceError>);
  });

  it("bounds tracked key count to prevent memory exhaustion", async () => {
    const limiter = new InMemorySlidingWindowRateLimiter({ maxTrackedKeys: 5 });
    for (let i = 0; i < 12; i += 1) {
      await limiter.consume(`ip:10.0.0.${i}`, RATE_LIMIT_POLICIES.auth);
    }
    expect(limiter.trackedKeyCount).toBeLessThanOrEqual(5);
  });

  it("short-circuits pre-auth check via assertRateLimitNotExhausted once failedAuth bucket is full", async () => {
    const limiter = new InMemorySlidingWindowRateLimiter();
    const policy: RateLimitPolicy = { name: "failed_auth_test", maxRequests: 2, windowMs: 60_000 };

    await assertRateLimitNotExhausted("ip:198.51.100.5", policy, limiter);
    await enforceRateLimit("ip:198.51.100.5", policy, limiter);
    await enforceRateLimit("ip:198.51.100.5", policy, limiter);

    await expect(
      assertRateLimitNotExhausted("ip:198.51.100.5", policy, limiter),
    ).rejects.toMatchObject({
      code: "RATE_LIMITED",
      statusCode: 429,
    });
  });
});

describe("PostgresSlidingWindowRateLimiter — Atomic Multi-Instance & Failure Behavior", () => {
  let ctx: TestDatabaseHandle;

  beforeAll(async () => {
    ctx = await createTestDatabase();
  });

  afterAll(async () => {
    await ctx.close();
  });

  it("enforces consistent shared limits across multiple independent replica instances", async () => {
    const now = 1_800_000_000_000;
    const replicaA = new PostgresSlidingWindowRateLimiter({
      db: ctx.db,
      now: () => now,
      cleanupIntervalMs: 0,
    });
    const replicaB = new PostgresSlidingWindowRateLimiter({
      db: ctx.db,
      now: () => now,
      cleanupIntervalMs: 0,
    });
    const policy: RateLimitPolicy = { name: "shared_auth", maxRequests: 5, windowMs: 60_000 };

    // Interleave 5 hits across replicaA (3) and replicaB (2)
    expect((await replicaA.consume("ip:203.0.113.10", policy)).allowed).toBe(true);
    expect((await replicaB.consume("ip:203.0.113.10", policy)).allowed).toBe(true);
    expect((await replicaA.consume("ip:203.0.113.10", policy)).allowed).toBe(true);
    expect((await replicaB.consume("ip:203.0.113.10", policy)).allowed).toBe(true);
    const fifth = await replicaA.consume("ip:203.0.113.10", policy);
    expect(fifth.allowed).toBe(true);
    expect(fifth.remaining).toBe(0);

    // 6th hit on replicaB MUST be denied immediately with accurate Retry-After
    const sixth = await replicaB.consume("ip:203.0.113.10", policy);
    expect(sixth.allowed).toBe(false);
    expect(sixth.remaining).toBe(0);
    expect(sixth.retryAfterSeconds).toBeGreaterThanOrEqual(1);

    // Pre-auth non-consuming check on replicaA sees the shared exhaustion
    await expect(
      assertRateLimitNotExhausted("ip:203.0.113.10", policy, replicaA),
    ).rejects.toMatchObject({
      code: "RATE_LIMITED",
      statusCode: 429,
    });

    // Different key remains isolated
    expect((await replicaB.consume("ip:203.0.113.99", policy)).allowed).toBe(true);
  });

  it("prevents race-condition overshoots under concurrent burst across 3 simulated replicas", async () => {
    const now = 1_800_000_060_000;
    const replicas = [
      new PostgresSlidingWindowRateLimiter({ db: ctx.db, now: () => now, cleanupIntervalMs: 0 }),
      new PostgresSlidingWindowRateLimiter({ db: ctx.db, now: () => now, cleanupIntervalMs: 0 }),
      new PostgresSlidingWindowRateLimiter({ db: ctx.db, now: () => now, cleanupIntervalMs: 0 }),
    ];
    const policy: RateLimitPolicy = { name: "burst_test", maxRequests: 7, windowMs: 60_000 };

    const decisions = await Promise.all(
      Array.from({ length: 24 }, (_, idx) =>
        replicas[idx % replicas.length]!.consume("user:concurrent-burst", policy),
      ),
    );

    const allowedCount = decisions.filter((d) => d.allowed).length;
    const deniedCount = decisions.filter((d) => !d.allowed).length;

    expect(allowedCount).toBe(7);
    expect(deniedCount).toBe(17);
  });

  it("enforces sliding-window carry-over across window boundaries and cleans expired buckets", async () => {
    let now = 1_800_000_120_000; // aligned to 60_000 ms boundary
    const limiter = new PostgresSlidingWindowRateLimiter({
      db: ctx.db,
      now: () => now,
      cleanupIntervalMs: 0,
    });
    const policy: RateLimitPolicy = { name: "slide_test", maxRequests: 10, windowMs: 60_000 };

    // Exhaust window 1 (10 hits)
    for (let i = 0; i < 10; i += 1) {
      expect((await limiter.consume("user:slide", policy)).allowed).toBe(true);
    }
    expect((await limiter.consume("user:slide", policy)).allowed).toBe(false);

    // Move 50% into window 2 -> previous window contributes FLOOR(10 * 0.5) = 5 hits
    now = 1_800_000_210_000;
    for (let i = 0; i < 5; i += 1) {
      expect((await limiter.consume("user:slide", policy)).allowed).toBe(true);
    }
    // 6th hit in window 2 exceeds sliding limit (5 + 5 = 10)
    const blockedMid = await limiter.consume("user:slide", policy);
    expect(blockedMid.allowed).toBe(false);
    expect(blockedMid.retryAfterSeconds).toBeGreaterThanOrEqual(1);

    // Add a fresh active bucket in window 4 while window 2 bucket expires
    now = 1_800_000_360_000;
    expect((await limiter.consume("user:fresh", policy)).allowed).toBe(true);

    const removed = await limiter.cleanupExpired(now);
    expect(removed).toBeGreaterThanOrEqual(1);

    const remainingRows = await ctx.db.select().from(schema.rateLimitBuckets);
    expect(remainingRows.some((r) => r.bucketKey === "slide_test:user:slide")).toBe(false);
    expect(remainingRows.some((r) => r.bucketKey === "slide_test:user:fresh")).toBe(true);
  });

  it("supports configurable fallback and fail-closed DB failure modes", async () => {
    const brokenDb = {
      execute: async () => {
        throw new Error("ECONNREFUSED: PostgreSQL unavailable");
      },
    } as unknown as Database;

    const observedErrors: string[] = [];
    const policy: RateLimitPolicy = { name: "db_fail", maxRequests: 2, windowMs: 60_000 };

    // 1. Fallback mode degrades safely to local in-memory limiting (never wide-open)
    const fallbackLimiter = new PostgresSlidingWindowRateLimiter({
      db: brokenDb,
      failureMode: "fallback",
      onDbError: (_err, op) => observedErrors.push(op),
    });

    expect((await fallbackLimiter.consume("ip:198.51.100.77", policy)).allowed).toBe(true);
    expect((await fallbackLimiter.consume("ip:198.51.100.77", policy)).allowed).toBe(true);
    expect((await fallbackLimiter.consume("ip:198.51.100.77", policy)).allowed).toBe(false);
    expect(observedErrors.length).toBe(3);

    // 2. Fail-closed mode rejects with HTTP 503 SERVICE_UNAVAILABLE
    const failClosedLimiter = new PostgresSlidingWindowRateLimiter({
      db: brokenDb,
      failureMode: "fail-closed",
      onDbError: () => {},
    });

    await expect(failClosedLimiter.consume("ip:198.51.100.77", policy)).rejects.toMatchObject({
      name: "ApiServiceError",
      code: "SERVICE_UNAVAILABLE",
      statusCode: 503,
    } satisfies Partial<ApiServiceError>);

    await expect(failClosedLimiter.check("ip:198.51.100.77", policy)).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
      statusCode: 503,
    });
  });

  it("resolves configurable environment overrides while preserving default policy names", () => {
    const prevAuthMax = process.env.RATE_LIMIT_AUTH_MAX;
    const prevWin = process.env.RATE_LIMIT_WINDOW_MS;
    try {
      process.env.RATE_LIMIT_AUTH_MAX = "12";
      process.env.RATE_LIMIT_WINDOW_MS = "30000";
      resetServerEnvCache();

      const resolved = getConfiguredRateLimitPolicy("auth");
      expect(resolved).toEqual({ name: "auth", maxRequests: 12, windowMs: 30_000 });
    } finally {
      if (prevAuthMax === undefined) {
        delete process.env.RATE_LIMIT_AUTH_MAX;
      } else {
        process.env.RATE_LIMIT_AUTH_MAX = prevAuthMax;
      }
      if (prevWin === undefined) {
        delete process.env.RATE_LIMIT_WINDOW_MS;
      } else {
        process.env.RATE_LIMIT_WINDOW_MS = prevWin;
      }
      resetServerEnvCache();
    }
  });
});
