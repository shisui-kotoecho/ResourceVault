import { bigint, index, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/**
 * Shared zero-Redis PostgreSQL rate-limiting bucket store (ADR-006).
 * Updated atomically via INSERT ... ON CONFLICT (bucket_key) DO UPDATE so multiple
 * application replicas enforce identical sliding-window limits with zero race conditions.
 */
export const rateLimitBuckets = pgTable(
  "rate_limit_buckets",
  {
    bucketKey: text("bucket_key").primaryKey(),
    windowStartMs: bigint("window_start_ms", { mode: "number" }).notNull(),
    expiresAtMs: bigint("expires_at_ms", { mode: "number" }).notNull(),
    hitCount: integer("hit_count").notNull().default(1),
    prevWindowCount: integer("prev_window_count").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("idx_rate_limit_buckets_expires_at").on(table.expiresAtMs)],
);
