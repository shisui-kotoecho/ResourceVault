import { createHash } from "node:crypto";
import { getDatabase, schema, sql, type Database } from "@rv/database";
import type { AuthInstance } from "./server";
import { getAuth } from "./server";

export const AUTH_USERNAME_REGEX = /^[a-z0-9](?:[a-z0-9._-]{1,28}[a-z0-9])$/;

export const AUTH_RESERVED_USERNAMES = new Set<string>([
  "admin",
  "administrator",
  "api",
  "auth",
  "login",
  "logout",
  "me",
  "null",
  "profile",
  "register",
  "root",
  "security",
  "settings",
  "signin",
  "signout",
  "signup",
  "support",
  "system",
  "undefined",
  "workspace",
  "workspaces",
]);

export const GENERIC_INVALID_CREDENTIALS_MESSAGE = "Invalid email, username, or password.";

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export function normalizeAuthUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

export function validateAuthUsername(
  raw: string,
):
  | { readonly ok: true; readonly normalized: string }
  | { readonly ok: false; readonly message: string } {
  const normalized = normalizeAuthUsername(raw);
  if (normalized.length < 3) {
    return { ok: false, message: "Username must be at least 3 characters." };
  }
  if (normalized.length > 30) {
    return { ok: false, message: "Username must be at most 30 characters." };
  }
  if (!AUTH_USERNAME_REGEX.test(normalized)) {
    return {
      ok: false,
      message:
        "Username must start and end with a letter or number and contain only letters, numbers, '.', '_', or '-'.",
    };
  }
  if (normalized.includes("..")) {
    return { ok: false, message: "Username cannot contain consecutive dots." };
  }
  if (AUTH_RESERVED_USERNAMES.has(normalized)) {
    return { ok: false, message: "This username is reserved." };
  }
  return { ok: true, normalized };
}

export interface SignInWithIdentifierInput {
  readonly identifier: string;
  readonly password: string;
  readonly rememberMe?: boolean;
  readonly requestUrl: string;
  readonly headers: Headers;
  readonly auth?: AuthInstance;
  readonly db?: Database;
}

function jsonErrorResponse(status: number, code: string, message: string): Response {
  return new Response(JSON.stringify({ code, message }), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function buildForwardedHeaders(incoming: Headers): Headers {
  const forwarded = new Headers();
  forwarded.set("content-type", "application/json");
  const passthroughKeys = [
    "origin",
    "referer",
    "user-agent",
    "x-forwarded-for",
    "x-real-ip",
    "x-forwarded-host",
    "x-forwarded-proto",
  ];
  for (const key of passthroughKeys) {
    const value = incoming.get(key);
    if (value) {
      forwarded.set(key, value);
    }
  }
  return forwarded;
}

/**
 * Authenticates a user by either registered email address or registered username.
 *
 * Security invariants:
 * - Resolves username case-insensitively (`lower(username)`) to the existing user's email
 *   and delegates password verification + session creation strictly to Better Auth.
 * - Never creates a second account during login and never bypasses password checks.
 * - Unknown email, unknown username, invalid identifier format, and wrong password
 *   all execute Better Auth's sign-in path and return an indistinguishable generic 401
 *   message to prevent account/username enumeration.
 */
export async function signInWithIdentifier(input: SignInWithIdentifierInput): Promise<Response> {
  const rawIdentifier = typeof input.identifier === "string" ? input.identifier.trim() : "";
  const password = typeof input.password === "string" ? input.password : "";

  if (!rawIdentifier || rawIdentifier.length > 254 || hasControlChars(rawIdentifier)) {
    return jsonErrorResponse(400, "VALIDATION_ERROR", "Please enter a valid email or username.");
  }
  if (!password || password.length > 128) {
    return jsonErrorResponse(400, "VALIDATION_ERROR", "Please enter your password.");
  }

  const normalizedIdentifier = rawIdentifier.toLowerCase();
  const auth = input.auth ?? getAuth();
  const db = input.db ?? getDatabase();

  let targetEmail: string;
  if (normalizedIdentifier.includes("@")) {
    targetEmail = normalizedIdentifier;
  } else {
    const validUsername = validateAuthUsername(normalizedIdentifier);
    let resolvedEmail: string | null = null;
    if (validUsername.ok) {
      const rows = await db
        .select({ email: schema.users.email })
        .from(schema.users)
        .where(sql`lower(${schema.users.username}) = ${validUsername.normalized}`)
        .limit(1);
      resolvedEmail = rows[0]?.email ?? null;
    }

    if (resolvedEmail) {
      targetEmail = resolvedEmail;
    } else {
      // Delegate with a synthetic non-existent email so Better Auth performs its standard
      // failure path (timing parity) without ever matching a real user.
      const digest = createHash("sha256").update(normalizedIdentifier).digest("hex").slice(0, 16);
      targetEmail = `nonexistent-${digest}@invalid.resourcevault.local`;
    }
  }

  let delegateOrigin = "http://localhost:3000";
  try {
    delegateOrigin = new URL(input.requestUrl).origin;
  } catch {
    // Fallback to default local origin if requestUrl is malformed.
  }

  const delegatedRequest = new Request(`${delegateOrigin}/api/auth/sign-in/email`, {
    method: "POST",
    headers: buildForwardedHeaders(input.headers),
    body: JSON.stringify({
      email: targetEmail,
      password,
      ...(input.rememberMe !== undefined ? { rememberMe: input.rememberMe } : {}),
    }),
  });

  const authResponse = await auth.handler(delegatedRequest);
  if (authResponse.ok) {
    return authResponse;
  }

  // Preserve 403 email-verification-required (returned by Better Auth only after password matches)
  // and 429 rate-limit responses cleanly.
  if (authResponse.status === 403 || authResponse.status === 429) {
    return authResponse;
  }

  // Normalize all authentication failures (400/401) into a single indistinguishable response
  // so attackers cannot enumerate valid emails vs usernames.
  if (authResponse.status === 400 || authResponse.status === 401) {
    return jsonErrorResponse(401, "INVALID_CREDENTIALS", GENERIC_INVALID_CREDENTIALS_MESSAGE);
  }

  return authResponse;
}
