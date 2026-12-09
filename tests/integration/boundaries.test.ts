import { readFileSync } from "node:fs";
import path from "node:path";
import { validateMcpClientConfig } from "@rv/mcp-core";
import { describe, expect, it } from "vitest";

const repoRoot = process.cwd();

function readPackageDeps(relativePkgPath: string): string[] {
  const pkgPath = path.join(repoRoot, relativePkgPath);
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  return [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})];
}

describe("Monorepo architectural boundary invariants", () => {
  it("prevents MCP and Browser Extension packages from depending on PostgreSQL or server internals", () => {
    const forbidden = ["@rv/database", "@rv/auth", "@rv/storage", "@rv/api", "pg", "drizzle-orm"];

    for (const pkgPath of [
      "packages/mcp-core/package.json",
      "apps/mcp/package.json",
      "apps/extension/package.json",
    ]) {
      const deps = readPackageDeps(pkgPath);
      for (const banned of forbidden) {
        expect(deps, `${pkgPath} must not depend on ${banned}`).not.toContain(banned);
      }
    }
  });

  it("prevents @rv/ui from depending on database, storage, auth, or api internals", () => {
    const forbidden = ["@rv/database", "@rv/auth", "@rv/storage", "@rv/api", "pg", "drizzle-orm"];
    const deps = readPackageDeps("packages/ui/package.json");
    for (const banned of forbidden) {
      expect(deps).not.toContain(banned);
    }
  });

  it("validates MCP HTTP configuration and rejects non-HTTP URLs or invalid token prefixes", () => {
    const valid = validateMcpClientConfig({
      apiBaseUrl: "http://localhost:3000/api/v1/",
      apiToken: "rv_live_exampletoken123456",
    });
    expect(valid.apiBaseUrl).toBe("http://localhost:3000/api/v1");

    expect(() =>
      validateMcpClientConfig({
        apiBaseUrl: "javascript:alert(1)",
        apiToken: "rv_live_example",
      }),
    ).toThrow();

    expect(() =>
      validateMcpClientConfig({
        apiBaseUrl: "https://vault.example.com/api/v1",
        apiToken: "invalid_token",
      }),
    ).toThrow(/rv_/);
  });
});
