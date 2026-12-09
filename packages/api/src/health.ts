import { checkDatabaseHealth } from "@rv/database";
import { checkStorageHealth } from "@rv/storage";
import type { HealthReport } from "@rv/types";

export interface HealthServiceOptions {
  readonly checkDb?: typeof checkDatabaseHealth;
  readonly checkStorage?: typeof checkStorageHealth;
  readonly version?: string;
}

export async function getHealthReport(options: HealthServiceOptions = {}): Promise<HealthReport> {
  const checkDb = options.checkDb ?? checkDatabaseHealth;
  const checkStorage = options.checkStorage ?? checkStorageHealth;

  const [dbCheck, storageCheck] = await Promise.all([checkDb(), checkStorage()]);
  const isHealthy = dbCheck.status === "connected" && storageCheck.status === "ok";

  return {
    status: isHealthy ? "ok" : "degraded",
    service: "resourcevault",
    version: options.version ?? "0.1.0",
    timestamp: new Date().toISOString(),
    checks: {
      app: "ok",
      database: dbCheck,
      storage: storageCheck,
    },
  };
}
