-- Additive migration: optional unique case-insensitive username on users
-- Preserves all existing accounts with NULL username (no fabricated usernames).
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "username" text;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_users_username_lower" ON "users" (lower("username")) WHERE "username" IS NOT NULL;
