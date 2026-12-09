import { randomUUID } from "node:crypto";
import {
  ApiServiceError,
  assertRateLimitNotExhausted,
  enforceRateLimit,
  fail,
  getConfiguredRateLimitPolicy,
  ok,
  type RateLimitDecision,
  type RateLimitPolicyName,
} from "@rv/api";
import { AuthError, requireActorFromHeaders } from "@rv/auth";
import { getServerEnv } from "@rv/config";
import type { ActorContext, ApiPaginationMeta } from "@rv/types";
import { uuidSchema } from "@rv/validation";
import { NextResponse } from "next/server";

export const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
} as const;

const SAFE_HTTP_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

interface ZodIssueLike {
  readonly path: readonly PropertyKey[];
  readonly message: string;
  readonly code?: string;
}

interface ZodErrorLike extends Error {
  readonly issues: readonly ZodIssueLike[];
}

export class InvalidJsonBodyError extends Error {
  constructor(message = "Request body must be valid JSON.") {
    super(message);
    this.name = "InvalidJsonBodyError";
  }
}

function isZodError(error: unknown): error is ZodErrorLike {
  return (
    error instanceof Error &&
    error.name === "ZodError" &&
    "issues" in error &&
    Array.isArray((error as { issues?: unknown }).issues)
  );
}

function tryParseOrigin(value: string | null | undefined): string | null {
  if (!value) {
    return null;
  }
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function collectAllowedOrigins(request: Request): Set<string> {
  const allowed = new Set<string>();
  const env = getServerEnv();

  const appOrigin = tryParseOrigin(env.APP_URL);
  if (appOrigin) {
    allowed.add(appOrigin);
    try {
      const parsedApp = new URL(appOrigin);
      const hostname = parsedApp.hostname.toLowerCase();
      const portPart = parsedApp.port ? `:${parsedApp.port}` : "";
      if (hostname === "localhost") {
        allowed.add(`${parsedApp.protocol}//127.0.0.1${portPart}`);
      } else if (hostname === "127.0.0.1") {
        allowed.add(`${parsedApp.protocol}//localhost${portPart}`);
      }
    } catch {
      // Ignore unexpected URL parse issues.
    }
  }

  let requestProtocol = "http:";
  try {
    const parsedRequestUrl = new URL(request.url);
    if (parsedRequestUrl.protocol === "http:" || parsedRequestUrl.protocol === "https:") {
      requestProtocol = parsedRequestUrl.protocol;
      allowed.add(parsedRequestUrl.origin);
    }
  } catch {
    // Ignore malformed request URL and rely on Host / APP_URL.
  }

  const hostHeader = request.headers.get("host")?.trim();
  if (hostHeader) {
    const hostOrigin = tryParseOrigin(`${requestProtocol}//${hostHeader}`);
    if (hostOrigin) {
      allowed.add(hostOrigin);
    }
  }

  if (env.TRUST_PROXY) {
    const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
    const forwardedProtoRaw = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
    const forwardedProto =
      forwardedProtoRaw === "https" || forwardedProtoRaw === "http"
        ? `${forwardedProtoRaw}:`
        : requestProtocol;

    if (forwardedHost) {
      const forwardedOrigin = tryParseOrigin(`${forwardedProto}//${forwardedHost}`);
      if (forwardedOrigin) {
        allowed.add(forwardedOrigin);
      }
    } else if (hostHeader && forwardedProto !== requestProtocol) {
      const proxyHostOrigin = tryParseOrigin(`${forwardedProto}//${hostHeader}`);
      if (proxyHostOrigin) {
        allowed.add(proxyHostOrigin);
      }
    }
  }

  return allowed;
}

export function createRequestId(): string {
  return randomUUID();
}

export function extractClientIp(request: Request): string {
  const env = getServerEnv();
  if (env.TRUST_PROXY) {
    // Prefer X-Real-IP first: reverse proxies (Caddy/Nginx) overwrite it from the true TCP peer
    // rather than appending to client-supplied values.
    const realIp = request.headers.get("x-real-ip")?.trim();
    if (realIp) {
      return realIp;
    }
    // When falling back to X-Forwarded-For, use the RIGHTMOST entry appended by the trusted proxy
    // so attackers cannot spoof the leftmost client-supplied IP to bypass rate limits.
    const forwardedHeader = request.headers.get("x-forwarded-for");
    if (forwardedHeader) {
      const parts = forwardedHeader
        .split(",")
        .map((part) => part.trim())
        .filter((part) => part.length > 0);
      const trustedHopIp = parts[parts.length - 1];
      if (trustedHopIp) {
        return trustedHopIp;
      }
    }
  }
  return "direct";
}

export async function enforceRequestRateLimit(
  request: Request,
  policyName: RateLimitPolicyName,
  actor?: ActorContext,
): Promise<RateLimitDecision> {
  const key = actor
    ? actor.apiTokenId
      ? `token:${actor.apiTokenId}`
      : `user:${actor.userId}`
    : `ip:${extractClientIp(request)}`;
  return enforceRateLimit(key, getConfiguredRateLimitPolicy(policyName));
}

export async function requireAuthenticatedActor(
  request: Request,
  options: { readonly rateLimitPolicy?: RateLimitPolicyName } = {},
): Promise<ActorContext> {
  // Block already-throttled brute-force IPs BEFORE running database token/session lookups
  const ipKey = `ip:${extractClientIp(request)}`;
  const failedAuthPolicy = getConfiguredRateLimitPolicy("failedAuth");
  await assertRateLimitNotExhausted(ipKey, failedAuthPolicy);

  let actor: ActorContext;
  try {
    actor = await requireActorFromHeaders(request.headers);
  } catch (error) {
    if (
      error instanceof AuthError &&
      (error.code === "UNAUTHORIZED" || error.code === "INVALID_TOKEN")
    ) {
      await enforceRateLimit(ipKey, failedAuthPolicy);
    }
    throw error;
  }

  const policyName =
    options.rateLimitPolicy ??
    (SAFE_HTTP_METHODS.has(request.method.toUpperCase()) ? "apiRead" : "apiWrite");
  await enforceRequestRateLimit(request, policyName, actor);
  return actor;
}

/**
 * Enforces same-origin CSRF defense for cookie-authenticated mutations.
 * Personal Access Token (Bearer rv_...) requests are exempt from browser CSRF.
 */
export function assertSameOriginMutation(request: Request, actor: ActorContext): void {
  if (actor.authMethod !== "session") {
    return;
  }

  if (SAFE_HTTP_METHODS.has(request.method.toUpperCase())) {
    return;
  }

  const fetchSite = request.headers.get("sec-fetch-site")?.trim().toLowerCase();
  if (fetchSite === "cross-site") {
    throw new AuthError("FORBIDDEN", "Cross-origin mutation rejected.");
  }

  const allowedOrigins = collectAllowedOrigins(request);
  const originHeader = request.headers.get("origin");
  if (originHeader !== null) {
    const parsedOrigin = tryParseOrigin(originHeader.trim());
    if (!parsedOrigin || !allowedOrigins.has(parsedOrigin)) {
      throw new AuthError("FORBIDDEN", "Cross-origin mutation rejected.");
    }
    return;
  }

  const refererHeader = request.headers.get("referer");
  if (refererHeader !== null) {
    const parsedRefererOrigin = tryParseOrigin(refererHeader.trim());
    if (!parsedRefererOrigin || !allowedOrigins.has(parsedRefererOrigin)) {
      throw new AuthError("FORBIDDEN", "Cross-origin mutation rejected.");
    }
    return;
  }

  throw new AuthError(
    "FORBIDDEN",
    "Missing Origin or Referer header on cookie-authenticated mutation.",
  );
}

export function parseUuidParam(value: string, paramName: string): string {
  const parsed = uuidSchema.safeParse(value);
  if (!parsed.success) {
    throw new ApiServiceError("VALIDATION_ERROR", `Invalid ${paramName} identifier.`, {
      fieldErrors: { [paramName]: [`${paramName} must be a valid UUID`] },
    });
  }
  return parsed.data;
}

export async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new InvalidJsonBodyError();
  }
}

export async function parseOptionalJsonBody(request: Request): Promise<unknown> {
  const raw = await request.text();
  if (raw.trim().length === 0) {
    return {};
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new InvalidJsonBodyError();
  }
}

export function extractQueryParams(
  searchParams: URLSearchParams,
  multiValueKeys: readonly string[] = [],
): Record<string, string | string[] | undefined> {
  const multiSet = new Set(multiValueKeys);
  const result: Record<string, string | string[] | undefined> = {};

  for (const key of new Set(searchParams.keys())) {
    if (multiSet.has(key)) {
      const values = searchParams.getAll(key);
      if (values.length > 0) {
        result[key] = values;
      }
    } else {
      const value = searchParams.get(key);
      if (value !== null) {
        result[key] = value;
      }
    }
  }

  return result;
}

export function jsonOk<T>(
  data: T,
  options: { readonly status?: number; readonly meta?: ApiPaginationMeta } = {},
): NextResponse {
  return NextResponse.json(ok(data, options.meta), {
    status: options.status ?? 200,
    headers: NO_STORE_HEADERS,
  });
}

export function handleApiError(error: unknown, requestId: string): NextResponse {
  if (error instanceof AuthError) {
    return NextResponse.json(fail(error.code, error.message, requestId), {
      status: error.statusCode,
      headers: NO_STORE_HEADERS,
    });
  }

  if (error instanceof ApiServiceError) {
    const headers: Record<string, string> = { ...NO_STORE_HEADERS };
    if (error.code === "RATE_LIMITED" && error.details && typeof error.details === "object") {
      const details = error.details as {
        readonly retryAfterSeconds?: unknown;
        readonly limit?: unknown;
      };
      if (typeof details.retryAfterSeconds === "number") {
        headers["Retry-After"] = String(details.retryAfterSeconds);
      }
      if (typeof details.limit === "number") {
        headers["X-RateLimit-Limit"] = String(details.limit);
        headers["X-RateLimit-Remaining"] = "0";
      }
    }
    return NextResponse.json(fail(error.code, error.message, requestId, error.details), {
      status: error.statusCode,
      headers,
    });
  }

  if (error instanceof InvalidJsonBodyError) {
    return NextResponse.json(fail("VALIDATION_ERROR", error.message, requestId), {
      status: 400,
      headers: NO_STORE_HEADERS,
    });
  }

  if (isZodError(error)) {
    const fieldErrors: Record<string, string[]> = {};
    const issues = error.issues.map((issue) => {
      const path = issue.path.map((segment) => String(segment)).join(".") || "_root";
      fieldErrors[path] ??= [];
      fieldErrors[path].push(issue.message);
      return {
        path,
        message: issue.message,
        ...(issue.code ? { code: issue.code } : {}),
      };
    });

    return NextResponse.json(
      fail("VALIDATION_ERROR", "Request validation failed.", requestId, {
        fieldErrors,
        issues,
      }),
      {
        status: 400,
        headers: NO_STORE_HEADERS,
      },
    );
  }

  console.error("[api]", requestId, error);
  return NextResponse.json(fail("INTERNAL_ERROR", "An unexpected error occurred.", requestId), {
    status: 500,
    headers: NO_STORE_HEADERS,
  });
}
