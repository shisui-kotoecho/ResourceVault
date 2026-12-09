-- Additive non-destructive migration: shared PostgreSQL sliding-window rate limiter buckets (ADR-006)
CREATE TABLE IF NOT EXISTS "rate_limit_buckets" (
  "bucket_key" text PRIMARY KEY NOT NULL,
  "window_start_ms" bigint NOT NULL,
  "expires_at_ms" bigint NOT NULL,
  "hit_count" integer DEFAULT 1 NOT NULL,
  "prev_window_count" integer DEFAULT 0 NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_rate_limit_buckets_expires_at" ON "rate_limit_buckets" USING btree ("expires_at_ms");
