import path from "node:path";
import { defineConfig } from "vitest/config";

const rootDir = import.meta.dirname;

export default defineConfig({
  resolve: {
    alias: {
      "@rv/types": path.resolve(rootDir, "packages/types/src/index.ts"),
      "@rv/config": path.resolve(rootDir, "packages/config/src/index.ts"),
      "@rv/validation": path.resolve(rootDir, "packages/validation/src/index.ts"),
      "@rv/database/schema": path.resolve(rootDir, "packages/database/src/schema/index.ts"),
      "@rv/database/testing": path.resolve(rootDir, "packages/database/src/testing.ts"),
      "@rv/database": path.resolve(rootDir, "packages/database/src/index.ts"),
      "@rv/storage": path.resolve(rootDir, "packages/storage/src/index.ts"),
      "@rv/auth/client": path.resolve(rootDir, "packages/auth/src/client.ts"),
      "@rv/auth": path.resolve(rootDir, "packages/auth/src/index.ts"),
      "@rv/api": path.resolve(rootDir, "packages/api/src/index.ts"),
      "@rv/ui": path.resolve(rootDir, "packages/ui/src/index.ts"),
      "@rv/mcp-core": path.resolve(rootDir, "packages/mcp-core/src/index.ts"),
      "@rv/mcp": path.resolve(rootDir, "apps/mcp/src/index.ts"),
      "@rv/extension": path.resolve(rootDir, "apps/extension/src/index.ts"),
    },
  },
  test: {
    globals: false,
    environment: "node",
    hookTimeout: 30_000,
    testTimeout: 30_000,
    include: [
      "packages/**/src/**/*.test.ts",
      "apps/**/src/**/*.test.ts",
      "tests/integration/**/*.test.ts",
    ],
    exclude: ["**/node_modules/**", "**/.next/**", "**/dist/**", "tests/e2e/**"],
    passWithNoTests: false,
  },
});
