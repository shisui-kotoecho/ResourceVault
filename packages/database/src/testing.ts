import { randomUUID } from "node:crypto";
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
 * - Uses TEST_DATABASE_URL (live PostgreSQL 17) when explicitly provided (e.g., CI / Docker),
 *   creating a dedicated ephemeral `rv_test_*` database per handle so concurrent Vitest files
 *   and multi-DB clean-install checks never collide.
 * - Otherwise boots an isolated in-memory PGlite PostgreSQL 17 instance with pg_trgm enabled.
 * Runs all Drizzle SQL migrations and seeds the 17 built-in resource types.
 */
export async function createTestDatabase(options?: {
  readonly seed?: boolean;
}): Promise<TestDatabaseHandle> {
  const shouldSeed = options?.seed ?? true;
  const externalUrl = process.env.TEST_DATABASE_URL;

  if (externalUrl) {
    const parsedUrl = new URL(externalUrl);
    const isolatedDbName = `rv_test_${randomUUID().replaceAll("-", "")}`;
    const adminPool = new Pool({ connectionString: externalUrl });
    let createdIsolatedDb = false;

    try {
      await adminPool.query(`CREATE DATABASE "${isolatedDbName}"`);
      createdIsolatedDb = true;
    } catch (error) {
      const code = (error as { code?: string }).code;
      // Only fall back to the direct database if role lacks CREATEDB privileges (42501).
      if (code !== "42501") {
        await adminPool.end();
        throw error;
      }
    }

    const targetUrl = new URL(parsedUrl.toString());
    if (createdIsolatedDb) {
      targetUrl.pathname = `/${isolatedDbName}`;
    } else {
      await adminPool.end();
    }

    const pool = new Pool({ connectionString: targetUrl.toString() });
    pool.on("error", () => {
      // Prevent idle client socket teardown errors during test database shutdown.
    });
    try {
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
          if (createdIsolatedDb) {
            try {
              for (let attempt = 0; attempt < 5; attempt += 1) {
                try {
                  await adminPool.query(`DROP DATABASE IF EXISTS "${isolatedDbName}"`);
                  break;
                } catch (err) {
                  const code = (err as { code?: string }).code;
                  // 55006 = object_in_use while Postgres finishes closing the terminated client socket.
                  if (code === "55006" && attempt < 4) {
                    await new Promise((resolve) => setTimeout(resolve, 40 * (attempt + 1)));
                    continue;
                  }
                  break;
                }
              }
            } finally {
              await adminPool.end();
            }
          }
        },
      };
    } catch (error) {
      await pool.end().catch(() => undefined);
      if (createdIsolatedDb) {
        await adminPool.query(`DROP DATABASE IF EXISTS "${isolatedDbName}"`).catch(() => undefined);
        await adminPool.end().catch(() => undefined);
      }
      throw error;
    }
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
