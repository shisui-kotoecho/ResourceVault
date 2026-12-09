import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { drizzle as drizzleNodePg } from "drizzle-orm/node-postgres";
import { migrate as migrateNodePg } from "drizzle-orm/node-postgres/migrator";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { Pool } from "pg";
import type { Database } from "./client";
import * as schema from "./schema";
import { seedSystemResourceTypes } from "./seed";

export interface TestDatabaseHandle {
  readonly db: Database;
  readonly dialect: "pglite" | "postgres";
  close(): Promise<void>;
}

const currentDir = path.dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS_FOLDER = path.resolve(currentDir, "../migrations");

/**
 * Provisions an isolated real PostgreSQL database for tests:
 * - Uses TEST_DATABASE_URL (live PostgreSQL 17) when explicitly provided (e.g., CI / Docker).
 * - Otherwise boots an isolated in-memory PGlite PostgreSQL 17 instance with pg_trgm enabled.
 * Runs all Drizzle SQL migrations and seeds the 17 built-in resource types.
 */
export async function createTestDatabase(options?: {
  readonly seed?: boolean;
}): Promise<TestDatabaseHandle> {
  const shouldSeed = options?.seed ?? true;
  const externalUrl = process.env.TEST_DATABASE_URL;

  if (externalUrl) {
    const pool = new Pool({ connectionString: externalUrl });
    const db = drizzleNodePg(pool, { schema });
    await migrateNodePg(db, { migrationsFolder: MIGRATIONS_FOLDER });
    if (shouldSeed) {
      await seedSystemResourceTypes(db);
    }
    return {
      db,
      dialect: "postgres",
      async close() {
        await pool.end();
      },
    };
  }

  const client = new PGlite({
    extensions: { pg_trgm },
  });
  const db = drizzlePglite(client, { schema });
  await migratePglite(db, { migrationsFolder: MIGRATIONS_FOLDER });
  if (shouldSeed) {
    await seedSystemResourceTypes(db);
  }

  return {
    db,
    dialect: "pglite",
    async close() {
      await client.close();
    },
  };
}
