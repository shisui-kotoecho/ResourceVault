import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { PGlite } from "@electric-sql/pglite";
import type { DatabaseHealthState } from "@rv/types";
import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { Pool } from "pg";
import * as schema from "./schema";

export type Database = PgDatabase<PgQueryResultHKT, typeof schema>;
export type NodeDatabase = NodePgDatabase<typeof schema>;

interface EmbeddedPgliteSingleton {
  rawClient: PGlite | null;
  readyPromise: Promise<PGlite> | null;
  db: NodeDatabase;
}

const EMBEDDED_PG_GLOBAL_KEY = "__rvEmbeddedPgliteSingleton" as const;

type GlobalWithEmbeddedPg = typeof globalThis & {
  [EMBEDDED_PG_GLOBAL_KEY]?: EmbeddedPgliteSingleton;
};

let poolInstance: Pool | null = null;
let dbInstance: NodeDatabase | null = null;

function resolveConnectionString(connectionString?: string): string | undefined {
  const explicit = connectionString?.trim();
  if (explicit) {
    return explicit;
  }
  const envUrl = process.env.DATABASE_URL?.trim();
  if (envUrl) {
    return envUrl;
  }
  return undefined;
}

function isEmbeddedPgliteAllowed(): boolean {
  return process.env.NODE_ENV !== "production" || process.env.RV_EMBEDDED_PG === "true";
}

function resolveMigrationsFolder(): string {
  const candidates: string[] = [];

  try {
    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    candidates.push(path.resolve(currentDir, "../migrations"));
  } catch {
    // Ignore when import.meta.url cannot be mapped to a file path in bundled builds.
  }

  const cwd = process.cwd();
  candidates.push(
    path.resolve(cwd, "packages/database/migrations"),
    path.resolve(cwd, "../../packages/database/migrations"),
    path.resolve(cwd, "../packages/database/migrations"),
    path.resolve(cwd, "migrations"),
  );

  for (const candidate of candidates) {
    if (existsSync(path.join(candidate, "meta", "_journal.json"))) {
      return candidate;
    }
  }

  throw new Error(
    `Unable to locate Drizzle migrations folder for embedded PGlite. Checked: ${candidates.join(", ")}`,
  );
}

function getOrCreateEmbeddedDatabase(): NodeDatabase {
  const globalScope = globalThis as GlobalWithEmbeddedPg;
  const existing = globalScope[EMBEDDED_PG_GLOBAL_KEY];
  if (existing) {
    return existing.db;
  }

  const state: EmbeddedPgliteSingleton = {
    rawClient: null,
    readyPromise: null,
    db: null as unknown as NodeDatabase,
  };

  const ensureReady = async (): Promise<PGlite> => {
    if (state.rawClient) {
      return state.rawClient;
    }

    if (!state.readyPromise) {
      state.readyPromise = (async () => {
        const [
          { PGlite: PGliteCtor },
          { pg_trgm },
          { migrate: migratePglite },
          { seedSystemResourceTypes },
        ] = await Promise.all([
          import("@electric-sql/pglite"),
          import("@electric-sql/pglite/contrib/pg_trgm"),
          import("drizzle-orm/pglite/migrator"),
          import("./seed"),
        ]);

        const dataDir = process.env.RV_EMBEDDED_PG_DATA_DIR?.trim() || undefined;
        const client = new PGliteCtor(
          dataDir ? { dataDir, extensions: { pg_trgm } } : { extensions: { pg_trgm } },
        );
        await client.waitReady;

        const rawDb = drizzlePglite(client, { schema });
        const migrationsFolder = resolveMigrationsFolder();
        await migratePglite(rawDb, { migrationsFolder });
        await seedSystemResourceTypes(rawDb);

        state.rawClient = client;
        return client;
      })().catch((error) => {
        state.readyPromise = null;
        throw error;
      });
    }

    return state.readyPromise;
  };

  const lazyPgliteClient = {
    async query(...args: Parameters<PGlite["query"]>) {
      const client = await ensureReady();
      return client.query(...args);
    },
    async exec(...args: Parameters<PGlite["exec"]>) {
      const client = await ensureReady();
      return client.exec(...args);
    },
    async transaction<T>(callback: Parameters<PGlite["transaction"]>[0]): Promise<T> {
      const client = await ensureReady();
      return client.transaction(callback) as Promise<T>;
    },
    async close() {
      if (state.rawClient) {
        const client = state.rawClient;
        state.rawClient = null;
        state.readyPromise = null;
        await client.close();
      }
    },
  };

  state.db = drizzlePglite(lazyPgliteClient as unknown as PGlite, {
    schema,
  }) as unknown as NodeDatabase;

  globalScope[EMBEDDED_PG_GLOBAL_KEY] = state;
  return state.db;
}

export function getDatabasePool(connectionString?: string): Pool {
  if (!poolInstance) {
    const url = resolveConnectionString(connectionString);
    if (!url) {
      throw new Error("DATABASE_URL is not configured.");
    }
    poolInstance = new Pool({
      connectionString: url,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 3_000,
    });
  }
  return poolInstance;
}

export function getDatabase(connectionString?: string): NodeDatabase {
  const url = resolveConnectionString(connectionString);
  if (url) {
    if (!dbInstance) {
      dbInstance = drizzle(getDatabasePool(url), { schema });
    }
    return dbInstance;
  }

  if (isEmbeddedPgliteAllowed()) {
    return getOrCreateEmbeddedDatabase();
  }

  throw new Error("DATABASE_URL is not configured.");
}

export async function closeDatabasePool(): Promise<void> {
  if (poolInstance) {
    const current = poolInstance;
    poolInstance = null;
    dbInstance = null;
    await current.end();
  }

  const globalScope = globalThis as GlobalWithEmbeddedPg;
  const embedded = globalScope[EMBEDDED_PG_GLOBAL_KEY];
  if (embedded) {
    delete globalScope[EMBEDDED_PG_GLOBAL_KEY];
    if (embedded.rawClient) {
      const client = embedded.rawClient;
      embedded.rawClient = null;
      embedded.readyPromise = null;
      await client.close();
    } else if (embedded.readyPromise) {
      const pending = embedded.readyPromise;
      embedded.readyPromise = null;
      try {
        const client = await pending;
        await client.close();
      } catch {
        // Ignore initialization errors during shutdown.
      }
    }
  }
}

export async function checkDatabaseHealth(
  connectionString?: string,
): Promise<{ status: DatabaseHealthState; latencyMs?: number }> {
  const url = resolveConnectionString(connectionString);
  if (!url && !isEmbeddedPgliteAllowed()) {
    return { status: "unconfigured" };
  }

  const startedAt = performance.now();
  try {
    const db = getDatabase(url);
    await db.execute(sql`SELECT 1`);
    return {
      status: "connected",
      latencyMs: Math.round(performance.now() - startedAt),
    };
  } catch {
    return {
      status: "unreachable",
      latencyMs: Math.round(performance.now() - startedAt),
    };
  }
}
