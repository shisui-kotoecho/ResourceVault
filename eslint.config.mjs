import js from "@eslint/js";
import prettier from "eslint-config-prettier";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/.next/**",
      "**/.turbo/**",
      "**/dist/**",
      "**/out/**",
      "**/coverage/**",
      "**/playwright-report/**",
      "**/test-results/**",
      "apps/web/next-env.d.ts",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/consistent-type-imports": [
        "error",
        { prefer: "type-imports", fixStyle: "inline-type-imports" },
      ],
    },
  },
  // Boundary Rule 1: @rv/types has zero internal workspace dependencies
  {
    files: ["packages/types/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@rv/*"],
              message: "@rv/types must remain a leaf package with zero @rv/* dependencies.",
            },
          ],
        },
      ],
    },
  },
  // Boundary Rule 2: @rv/validation may only depend on @rv/types
  {
    files: ["packages/validation/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "@rv/database*",
                "@rv/auth*",
                "@rv/storage*",
                "@rv/api*",
                "@rv/ui*",
                "@rv/mcp-core*",
              ],
              message: "@rv/validation may only depend on @rv/types.",
            },
          ],
        },
      ],
    },
  },
  // Boundary Rule 3: MCP and Browser Extension packages NEVER import database, auth server, storage, or API services directly
  {
    files: [
      "packages/mcp-core/**/*.{ts,tsx}",
      "apps/mcp/**/*.{ts,tsx}",
      "apps/extension/**/*.{ts,tsx}",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "@rv/database*",
                "@rv/auth*",
                "@rv/storage*",
                "@rv/api*",
                "pg",
                "drizzle-orm*",
              ],
              message:
                "MCP and Browser Extension packages must communicate exclusively over the authenticated HTTP API (/api/v1/*).",
            },
          ],
        },
      ],
    },
  },
  // Boundary Rule 4: UI package & client components NEVER import server/database packages
  {
    files: ["packages/ui/**/*.{ts,tsx}", "apps/web/src/components/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@rv/database*", "@rv/storage*", "@rv/api*", "pg", "drizzle-orm*"],
              message:
                "UI components must never import database, storage, or server application services.",
            },
          ],
        },
      ],
    },
  },
  // Boundary Rule 5: Web API Route Handlers must delegate through @rv/api, never raw Drizzle/pg
  {
    files: ["apps/web/src/app/api/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@rv/database*", "pg", "drizzle-orm*"],
              message:
                "API route handlers must delegate to @rv/api services instead of accessing PostgreSQL directly.",
            },
          ],
        },
      ],
    },
  },
  prettier,
);
