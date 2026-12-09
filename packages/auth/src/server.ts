import { getServerEnv, type ServerEnv } from "@rv/config";
import { type Database, generateId, getDatabase, schema, sql } from "@rv/database";
import type { ActorContext } from "@rv/types";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { createEmailProvider, type EmailProvider } from "./email";
import { AuthError } from "./errors";
import { validateAuthUsername } from "./identifier";
import { provisionPersonalWorkspace } from "./provisioning";
import { ApiTokenService } from "./tokens";

export interface CreateAuthOptions {
  readonly db?: Database;
  readonly env?: ServerEnv;
  readonly emailProvider?: EmailProvider;
  readonly enableNextCookies?: boolean;
}

const LOCAL_DEV_FALLBACK_SECRET = "resourcevault-local-dev-secret-change-me-in-production-32chars";

function buildTrustedOrigins(appUrl: string): string[] {
  const origins = new Set<string>();
  try {
    const parsed = new URL(appUrl);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      origins.add(parsed.origin);
      const hostname = parsed.hostname.toLowerCase();
      const portPart = parsed.port ? `:${parsed.port}` : "";
      if (hostname === "localhost") {
        origins.add(`${parsed.protocol}//127.0.0.1${portPart}`);
      } else if (hostname === "127.0.0.1") {
        origins.add(`${parsed.protocol}//localhost${portPart}`);
      }
    }
  } catch {
    origins.add(appUrl);
  }
  return Array.from(origins);
}

export function createAuth(options: CreateAuthOptions = {}) {
  const env = options.env ?? getServerEnv();
  const db = options.db ?? getDatabase();
  const emailProvider = options.emailProvider ?? createEmailProvider(env);
  const secret =
    env.AUTH_SECRET ?? (env.NODE_ENV !== "production" ? LOCAL_DEV_FALLBACK_SECRET : undefined);

  if (!secret || secret.length < 32) {
    throw new Error("AUTH_SECRET must be set to at least 32 characters.");
  }

  return betterAuth({
    appName: "ResourceVault",
    baseURL: env.APP_URL,
    trustedOrigins: buildTrustedOrigins(env.APP_URL),
    secret,
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: {
        user: schema.users,
        session: schema.sessions,
        account: schema.accounts,
        verification: schema.verifications,
      },
    }),
    advanced: {
      database: {
        generateId: () => generateId(),
      },
      useSecureCookies: env.NODE_ENV === "production" && env.APP_URL.startsWith("https://"),
    },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
      requireEmailVerification: env.AUTH_REQUIRE_EMAIL_VERIFICATION,
      async sendResetPassword({ user, url }) {
        await emailProvider.send({
          to: user.email,
          subject: "Reset your ResourceVault password",
          text: `Reset your ResourceVault password by opening this link:\n\n${url}\n\nIf you did not request a password reset, you can safely ignore this email.`,
        });
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
      async sendVerificationEmail({ user, url }) {
        await emailProvider.send({
          to: user.email,
          subject: "Verify your ResourceVault email address",
          text: `Verify your ResourceVault email by opening this link:\n\n${url}`,
        });
      },
    },
    user: {
      additionalFields: {
        username: {
          type: "string",
          required: false,
          input: true,
        },
      },
      changeEmail: {
        enabled: true,
        updateEmailWithoutVerification: false,
        async sendChangeEmailConfirmation({ user, newEmail, url }) {
          await emailProvider.send({
            to: user.email,
            subject: "Confirm your ResourceVault email change",
            text: `A request was made to change your ResourceVault email address to ${newEmail}.\n\nConfirm this change by opening the link below:\n\n${url}\n\nIf you did not request this change, you can safely ignore this email.`,
          });
        },
      },
    },
    session: {
      expiresIn: 60 * 60 * 24 * 7,
      updateAge: 60 * 60 * 24,
      additionalFields: {
        activeWorkspaceId: {
          type: "string",
          required: false,
        },
      },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            const rawUsername = (user as Record<string, unknown>).username;
            if (rawUsername === undefined || rawUsername === null) {
              return { data: { ...user, username: null } };
            }
            if (typeof rawUsername !== "string") {
              throw new APIError("BAD_REQUEST", { message: "Invalid username." });
            }
            const trimmed = rawUsername.trim();
            if (trimmed.length === 0) {
              return { data: { ...user, username: null } };
            }
            const check = validateAuthUsername(trimmed);
            if (!check.ok) {
              throw new APIError("BAD_REQUEST", { message: check.message });
            }
            const existing = await db
              .select({ id: schema.users.id })
              .from(schema.users)
              .where(sql`lower(${schema.users.username}) = ${check.normalized}`)
              .limit(1);
            if (existing.length > 0) {
              throw new APIError("CONFLICT", { message: "That username is already taken." });
            }
            return { data: { ...user, username: check.normalized } };
          },
          after: async (user) => {
            await provisionPersonalWorkspace(db, {
              id: user.id,
              name: user.name,
              email: user.email,
            });
          },
        },
      },
    },
    plugins: options.enableNextCookies ? [nextCookies()] : [],
  });
}

export type AuthInstance = ReturnType<typeof createAuth>;

let singletonAuth: AuthInstance | null = null;

export function getAuth(): AuthInstance {
  if (!singletonAuth) {
    singletonAuth = createAuth({ enableNextCookies: true });
  }
  return singletonAuth;
}

export function resetAuthSingleton(): void {
  singletonAuth = null;
}

/**
 * Resolves a verified server-side ActorContext from incoming HTTP headers.
 * Supports:
 * 1. Scoped Personal Access Tokens: Authorization: Bearer rv_live_...
 * 2. Better Auth HTTP-only session cookies.
 * Never trusts client-supplied userId headers or body parameters.
 */
export async function resolveActorFromHeaders(
  headers: Headers,
  deps: { readonly auth?: AuthInstance; readonly db?: Database } = {},
): Promise<ActorContext | null> {
  const ipAddress =
    headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? headers.get("x-real-ip") ?? undefined;
  const userAgent = headers.get("user-agent") ?? undefined;
  const authHeader = headers.get("authorization");

  if (authHeader?.toLowerCase().startsWith("bearer ")) {
    const rawToken = authHeader.slice(7).trim();
    const db = deps.db ?? getDatabase();
    const tokenService = new ApiTokenService(db);
    return tokenService.verifyToken(rawToken, {
      ipAddress,
      userAgent,
      clientHeader: headers.get("x-rv-client") ?? undefined,
    });
  }

  // Short-circuit requests carrying neither a Bearer token nor any cookie
  // so unauthenticated traffic never triggers database/session lookups.
  const cookieHeader = headers.get("cookie");
  if (!cookieHeader || !cookieHeader.includes("better-auth.session_token")) {
    return null;
  }

  const auth = deps.auth ?? getAuth();
  const session = await auth.api.getSession({ headers });
  if (!session?.user) {
    return null;
  }

  return {
    userId: session.user.id,
    email: session.user.email,
    authMethod: "session",
    channel: "web",
    ipAddress,
    userAgent,
  };
}

export async function requireActorFromHeaders(
  headers: Headers,
  deps: { readonly auth?: AuthInstance; readonly db?: Database } = {},
): Promise<ActorContext> {
  const actor = await resolveActorFromHeaders(headers, deps);
  if (!actor) {
    throw new AuthError("UNAUTHORIZED", "Authentication required.");
  }
  return actor;
}
