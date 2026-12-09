import "dotenv/config";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import * as schema from "./schema";
import { seedSystemResourceTypes } from "./seed-types";

function isEnabledFlag(raw: string | undefined, defaultValue: boolean): boolean {
  if (raw === undefined) {
    return defaultValue;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === "false" || normalized === "0") {
    return false;
  }
  if (normalized === "true" || normalized === "1") {
    return true;
  }
  return defaultValue;
}

function resolveMigrationsFolder(): string {
  const candidates: string[] = [];

  if (process.env.RV_MIGRATIONS_DIR) {
    candidates.push(path.resolve(process.env.RV_MIGRATIONS_DIR));
  }

  try {
    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    candidates.push(path.resolve(currentDir, "../migrations"));
  } catch {
    // Ignore when bundled into a standalone script where import.meta.url differs.
  }

  const cwd = process.cwd();
  candidates.push(
    path.resolve(cwd, "packages/database/migrations"),
    path.resolve(cwd, "migrations"),
    "/app/migrations",
  );

  for (const candidate of candidates) {
    if (existsSync(path.join(candidate, "meta", "_journal.json"))) {
      return candidate;
    }
  }

  throw new Error(`Unable to locate Drizzle migrations folder. Checked: ${candidates.join(", ")}`);
}

async function waitForDatabase(
  db: NodePgDatabase<typeof schema>,
  maxAttempts: number,
  delayMs: number,
): Promise<void> {
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await db.execute(sql`SELECT 1`);
      return;
    } catch (error) {
      if (attempt === maxAttempts) {
        throw error;
      }
      console.warn(
        `[db:init] Waiting for PostgreSQL (attempt ${attempt}/${maxAttempts})... retrying in ${delayMs}ms`,
      );
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

export async function initializeDatabase(): Promise<void> {
  const autoMigrate = isEnabledFlag(process.env.AUTO_MIGRATE, true);
  const autoSeed = isEnabledFlag(process.env.AUTO_SEED, true);
  if (!autoMigrate && !autoSeed) {
    console.info("[db:init] AUTO_MIGRATE and AUTO_SEED are disabled; skipping initialization.");
    return;
  }

  const connectionString = process.env.DATABASE_URL?.trim();
  if (!connectionString) {
    throw new Error("DATABASE_URL must be configured to run db:init.");
  }

  const maxAttempts = Number(process.env.DB_CONNECT_RETRIES ?? "15");
  const delayMs = Number(process.env.DB_CONNECT_RETRY_DELAY_MS ?? "2000");

  const pool = new Pool({
    connectionString,
    max: 4,
    idleTimeoutMillis: 15_000,
    connectionTimeoutMillis: 3_000,
  });

  try {
    const db = drizzle(pool, { schema });
    await waitForDatabase(
      db,
      Number.isFinite(maxAttempts) && maxAttempts > 0 ? maxAttempts : 15,
      Number.isFinite(delayMs) && delayMs > 0 ? delayMs : 2000,
    );

    if (autoMigrate) {
      const migrationsFolder = resolveMigrationsFolder();
      console.info(`[db:init] Applying Drizzle migrations from ${migrationsFolder}...`);
      await migrate(db, { migrationsFolder });
      console.info("[db:init] Drizzle migrations applied successfully.");
    } else {
      console.info("[db:init] AUTO_MIGRATE is disabled; skipping migrations.");
    }

    if (autoSeed) {
      const inserted = await seedSystemResourceTypes(db);
      console.info(
        `[db:init] System resource types verified (${inserted} new built-in types seeded).`,
      );
    } else {
      console.info("[db:init] AUTO_SEED is disabled; skipping built-in seed.");
    }
  } finally {
    await pool.end();
  }
}

const isDirectExecution =
  typeof process !== "undefined" &&
  process.argv[1] !== undefined &&
  (process.argv[1].endsWith("init.ts") || process.argv[1].endsWith("db-init.mjs"));

if (isDirectExecution) {
  initializeDatabase().catch((error) => {
    console.error("[db:init] Database initialization failed:", error);
    process.exitCode = 1;
  });
}
