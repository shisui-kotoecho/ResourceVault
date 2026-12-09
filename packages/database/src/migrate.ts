import "dotenv/config";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { closeDatabasePool, getDatabase } from "./client";

async function runMigrations(): Promise<void> {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const migrationsFolder = path.resolve(currentDir, "../migrations");

  if (!existsSync(migrationsFolder)) {
    console.info("No Drizzle migrations folder found yet; skipping migration run.");
    return;
  }

  const db = getDatabase();
  await migrate(db, { migrationsFolder });
  console.info("Drizzle migrations applied successfully.");
}

runMigrations()
  .catch((error) => {
    console.error("Failed to apply Drizzle migrations:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDatabasePool();
  });
