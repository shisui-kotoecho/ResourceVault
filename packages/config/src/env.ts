import { z } from "zod";

const booleanString = z
  .enum(["true", "false", "1", "0"])
  .transform((v) => v === "true" || v === "1");

const optionalNonEmptyString = z
  .string()
  .trim()
  .transform((v) => (v.length === 0 ? undefined : v))
  .optional();

export const serverEnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    APP_URL: z.url().default("http://localhost:3000"),
    TRUST_PROXY: booleanString.default(false),
    LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
    AUTO_MIGRATE: booleanString.default(true),
    AUTO_SEED: booleanString.default(true),

    DATABASE_URL: optionalNonEmptyString.refine(
      (v) => !v || v.startsWith("postgres://") || v.startsWith("postgresql://"),
      "DATABASE_URL must use a postgres:// or postgresql:// connection string",
    ),

    AUTH_SECRET: optionalNonEmptyString,
    AUTH_REQUIRE_EMAIL_VERIFICATION: booleanString.default(false),

    EMAIL_PROVIDER: z.enum(["console", "smtp"]).default("console"),
    SMTP_HOST: optionalNonEmptyString,
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
    SMTP_SECURE: booleanString.default(false),
    SMTP_USER: optionalNonEmptyString,
    SMTP_PASS: optionalNonEmptyString,
    SMTP_FROM: z.string().trim().min(1).default("ResourceVault <noreply@localhost>"),

    STORAGE_PROVIDER: z.enum(["local"]).default("local"),
    STORAGE_LOCAL_PATH: z.string().trim().min(1).default("./.data/storage"),
    UPLOAD_MAX_FILE_BYTES: z.coerce.number().int().min(1024).max(268_435_456).default(26_214_400),
    UPLOAD_MAX_THUMBNAIL_BYTES: z.coerce
      .number()
      .int()
      .min(1024)
      .max(26_214_400)
      .default(5_242_880),
    UPLOAD_MAX_AVATAR_BYTES: z.coerce.number().int().min(16_384).max(10_485_760).default(2_097_152),

    METADATA_FETCH_ENABLED: booleanString.default(true),
    METADATA_FETCH_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(5000),
    METADATA_FETCH_MAX_BYTES: z.coerce.number().int().min(4096).max(10_485_760).default(1_048_576),

    // Zero-Redis Rate Limiting (ADR-006): shared PostgreSQL backend + configurable limits
    RATE_LIMIT_BACKEND: z.enum(["auto", "postgres", "memory"]).default("auto"),
    RATE_LIMIT_DB_FAILURE_MODE: z.enum(["fallback", "fail-closed"]).default("fallback"),
    RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).max(3_600_000).default(60_000),
    RATE_LIMIT_AUTH_MAX: z.coerce.number().int().min(1).max(10_000).default(30),
    RATE_LIMIT_FAILED_AUTH_MAX: z.coerce.number().int().min(1).max(10_000).default(30),
    RATE_LIMIT_API_READ_MAX: z.coerce.number().int().min(1).max(100_000).default(300),
    RATE_LIMIT_API_WRITE_MAX: z.coerce.number().int().min(1).max(100_000).default(120),
    RATE_LIMIT_UPLOAD_MAX: z.coerce.number().int().min(1).max(10_000).default(30),
    RATE_LIMIT_METADATA_MAX: z.coerce.number().int().min(1).max(10_000).default(30),
    RATE_LIMIT_IMPORT_EXPORT_MAX: z.coerce.number().int().min(1).max(10_000).default(15),
  })
  .superRefine((env, ctx) => {
    if (env.EMAIL_PROVIDER === "smtp" && !env.SMTP_HOST) {
      ctx.addIssue({
        code: "custom",
        path: ["SMTP_HOST"],
        message: "SMTP_HOST is required when EMAIL_PROVIDER is set to 'smtp'",
      });
    }

    if (env.NODE_ENV === "production") {
      if (!env.AUTH_SECRET || env.AUTH_SECRET.length < 32) {
        ctx.addIssue({
          code: "custom",
          path: ["AUTH_SECRET"],
          message: "AUTH_SECRET must be at least 32 characters in production",
        });
      } else if (
        env.AUTH_SECRET === "replace-with-a-random-secret-at-least-32-characters-long" ||
        /^(replace[-_]with|change[-_]me|dev[-_]only|example[-_]secret|insecure)/i.test(
          env.AUTH_SECRET,
        )
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["AUTH_SECRET"],
          message:
            "AUTH_SECRET must not use a placeholder value in production; generate a unique random secret (e.g. openssl rand -hex 32)",
        });
      }
      if (!env.DATABASE_URL) {
        ctx.addIssue({
          code: "custom",
          path: ["DATABASE_URL"],
          message: "DATABASE_URL is required in production",
        });
      }
    }
  });

export type ServerEnv = z.infer<typeof serverEnvSchema>;

export const publicEnvSchema = z.object({
  NEXT_PUBLIC_APP_URL: z.url().default("http://localhost:3000"),
});

export type PublicEnv = z.infer<typeof publicEnvSchema>;

export function parseServerEnv(raw: Record<string, string | undefined> = process.env): ServerEnv {
  return serverEnvSchema.parse(raw);
}

export function parsePublicEnv(raw: Record<string, string | undefined> = process.env): PublicEnv {
  return publicEnvSchema.parse({
    NEXT_PUBLIC_APP_URL: raw.NEXT_PUBLIC_APP_URL,
  });
}

let cachedServerEnv: ServerEnv | null = null;

export function getServerEnv(): ServerEnv {
  if (!cachedServerEnv) {
    cachedServerEnv = parseServerEnv(process.env);
  }
  return cachedServerEnv;
}

export function resetServerEnvCache(): void {
  cachedServerEnv = null;
}
