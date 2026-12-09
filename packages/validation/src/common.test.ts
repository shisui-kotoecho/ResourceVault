import { describe, expect, it } from "vitest";
import { paginationQuerySchema, safeHttpUrlSchema, slugSchema, titleSchema } from "./common";

describe("@rv/validation common schemas", () => {
  it("accepts valid http and https URLs", () => {
    expect(safeHttpUrlSchema.parse("https://example.com/docs?q=1")).toBe(
      "https://example.com/docs?q=1",
    );
    expect(safeHttpUrlSchema.parse("http://localhost:3000/health")).toBe(
      "http://localhost:3000/health",
    );
  });

  it("rejects XSS and non-HTTP(S) URL schemes", () => {
    const unsafeUrls = [
      "javascript:alert(1)",
      "JAVASCRIPT:alert(document.cookie)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      "file:///etc/passwd",
      "ftp://example.com/file.zip",
      "not-a-url",
    ];

    for (const candidate of unsafeUrls) {
      expect(safeHttpUrlSchema.safeParse(candidate).success).toBe(false);
    }
  });

  it("enforces slug format and lowercases input", () => {
    expect(slugSchema.parse("Design-Resources")).toBe("design-resources");
    expect(slugSchema.safeParse("bad slug!").success).toBe(false);
    expect(slugSchema.safeParse("-leading-hyphen").success).toBe(false);
  });

  it("clamps and defaults pagination limits safely", () => {
    expect(paginationQuerySchema.parse({})).toEqual({ limit: 24 });
    expect(paginationQuerySchema.parse({ limit: "50" })).toEqual({ limit: 50 });
    expect(paginationQuerySchema.safeParse({ limit: 500 }).success).toBe(false);
    expect(paginationQuerySchema.safeParse({ limit: 0 }).success).toBe(false);
  });

  it("rejects blank or whitespace-only titles", () => {
    expect(titleSchema.safeParse("   ").success).toBe(false);
    expect(titleSchema.parse("  ResourceVault  ")).toBe("ResourceVault");
  });
});
