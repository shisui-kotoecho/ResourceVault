import { describe, expect, it } from "vitest";
import { parsePublicEnv, parseServerEnv } from "./env";

describe("@rv/config environment validation", () => {
  it("parses sensible zero-cost development defaults", () => {
    const env = parseServerEnv({ NODE_ENV: "development" });
    expect(env.PORT).toBe(3000);
    expect(env.EMAIL_PROVIDER).toBe("console");
    expect(env.AUTH_REQUIRE_EMAIL_VERIFICATION).toBe(false);
    expect(env.STORAGE_PROVIDER).toBe("local");
    expect(env.METADATA_FETCH_ENABLED).toBe(true);
  });

  it("requires SMTP_HOST when EMAIL_PROVIDER is smtp", () => {
    expect(() =>
      parseServerEnv({
        NODE_ENV: "development",
        EMAIL_PROVIDER: "smtp",
      }),
    ).toThrow(/SMTP_HOST/);
  });

  it("rejects non-postgres DATABASE_URL schemes", () => {
    expect(() =>
      parseServerEnv({
        NODE_ENV: "development",
        DATABASE_URL: "mysql://user:pass@localhost:3306/db",
      }),
    ).toThrow(/postgres/);
  });

  it("enforces strong AUTH_SECRET and DATABASE_URL in production", () => {
    expect(() =>
      parseServerEnv({
        NODE_ENV: "production",
        AUTH_SECRET: "too-short",
      }),
    ).toThrow(/AUTH_SECRET/);

    expect(() =>
      parseServerEnv({
        NODE_ENV: "production",
        AUTH_SECRET: "replace-with-a-random-secret-at-least-32-characters-long",
        DATABASE_URL: "postgresql://resourcevault:secret@postgres:5432/resourcevault",
      }),
    ).toThrow(/placeholder/i);

    const validProd = parseServerEnv({
      NODE_ENV: "production",
      AUTH_SECRET: "a".repeat(32),
      DATABASE_URL: "postgresql://resourcevault:secret@postgres:5432/resourcevault",
    });
    expect(validProd.NODE_ENV).toBe("production");
  });

  it("validates public environment variables without exposing secrets", () => {
    const pub = parsePublicEnv({ NEXT_PUBLIC_APP_URL: "https://vault.example.com" });
    expect(pub.NEXT_PUBLIC_APP_URL).toBe("https://vault.example.com");
  });
});
