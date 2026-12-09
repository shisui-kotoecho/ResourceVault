import "dotenv/config";
import { closeDatabasePool, getDatabase } from "./client";
import { seedSystemResourceTypes } from "./seed-types";

export {
  seedSystemResourceTypes,
  SYSTEM_RESOURCE_TYPES,
  type SeedDatabase,
  type SystemResourceTypeSeed,
} from "./seed-types";

const isDirectExecution =
  typeof process !== "undefined" &&
  process.argv[1] !== undefined &&
  process.argv[1].endsWith("seed.ts");

if (isDirectExecution) {
  const db = getDatabase();
  seedSystemResourceTypes(db)
    .then((count) => {
      console.info(`Seed complete: ${count} new system resource types inserted.`);
    })
    .catch((error) => {
      console.error("Failed to seed database:", error);
      process.exitCode = 1;
    })
    .finally(async () => {
      await closeDatabasePool();
    });
}
