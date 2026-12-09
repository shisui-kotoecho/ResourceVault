import { safeHttpUrlSchema } from "@rv/validation";

export const DEFAULT_MCP_API_BASE_URL = "http://127.0.0.1:3000";
export const DEFAULT_MCP_HTTP_HOST = "127.0.0.1";
export const DEFAULT_MCP_HTTP_PORT = 3100;
export const DEFAULT_MCP_TIMEOUT_MS = 15_000;
export const MIN_MCP_TIMEOUT_MS = 1_000;
export const MAX_MCP_TIMEOUT_MS = 60_000;
export const DEFAULT_MCP_HTTP_MAX_BODY_BYTES = 1_048_576; // 1 MiB
export const MIN_MCP_HTTP_MAX_BODY_BYTES = 1_024;
export const MAX_MCP_HTTP_MAX_BODY_BYTES = 10 * 1_048_576; // 10 MiB
export const MIN_RV_TOKEN_LENGTH = 16;

export const DEFAULT_LOOPBACK_ORIGIN_PATTERNS = [
  "http://localhost:*",
  "http://127.0.0.1:*",
  "http://[::1]:*",
] as const;

export type McpTransportMode = "stdio" | "http";

export interface McpHttpServerConfig {
  readonly host: string;
  readonly port: number;
  readonly apiBaseUrl: string;
  readonly timeoutMs: number;
  readonly allowedOrigins: readonly string[];
  readonly maxRequestBodyBytes: number;
}

/**
 * Redacts any ResourceVault PAT (`rv_...`) before writing error diagnostics to stderr.
 */
export function redactSecrets(input: string): string {
  return input.replace(/(?<![A-Za-z0-9])rv_[A-Za-z0-9._-]{4,}/g, "rv_[REDACTED]");
}

/**
 * Parses CLI / environment transport mode (`stdio` or `http` / `streamable-http`).
 */
export function parseMcpTransport(value?: string): McpTransportMode {
  const normalized = value?.trim().toLowerCase();
  if (!normalized || normalized === "stdio") {
    return "stdio";
  }
  if (normalized === "http" || normalized === "streamable-http") {
    return "http";
  }
  throw new Error(
    `Invalid MCP transport "${value}". Supported transports are "stdio" and "http" (or "streamable-http").`,
  );
}

/**
 * Extracts and validates a `Bearer rv_...` Personal Access Token from an HTTP Authorization header.
 * Returns `null` when absent, duplicated, malformed, missing the `rv_` prefix, or shorter than 16 characters.
 */
export function extractBearerToken(
  authorizationHeader: string | readonly string[] | undefined,
): string | null {
  if (typeof authorizationHeader !== "string") {
    return null;
  }

  const match = /^\s*Bearer\s+(\S+)\s*$/i.exec(authorizationHeader);
  const token = match?.[1];
  if (!token) {
    return null;
  }

  if (!token.startsWith("rv_") || token.length < MIN_RV_TOKEN_LENGTH || /[\s\r\n\0]/.test(token)) {
    return null;
  }

  return token;
}

function tryParseHttpOrigin(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function normalizeAllowedOriginPattern(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("Allowed origin entry cannot be empty.");
  }

  if (trimmed.endsWith(":*")) {
    const baseWithoutPort = trimmed.slice(0, -2);
    let parsed: URL;
    try {
      parsed = new URL(baseWithoutPort);
    } catch {
      throw new Error(`Invalid MCP_ALLOWED_ORIGINS wildcard entry: "${trimmed}".`);
    }

    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      parsed.port !== "" ||
      parsed.username !== "" ||
      parsed.password !== "" ||
      parsed.pathname !== "/" ||
      parsed.search !== "" ||
      parsed.hash !== ""
    ) {
      throw new Error(`Invalid MCP_ALLOWED_ORIGINS wildcard entry: "${trimmed}".`);
    }

    return `${parsed.protocol}//${parsed.hostname.toLowerCase()}:*`;
  }

  const origin = tryParseHttpOrigin(trimmed);
  if (!origin) {
    throw new Error(`Invalid MCP_ALLOWED_ORIGINS entry: "${trimmed}".`);
  }

  const parsed = new URL(trimmed);
  if (
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.pathname !== "/" ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    trimmed.includes("?") ||
    trimmed.includes("#") ||
    trimmed.endsWith("/")
  ) {
    throw new Error(
      `Invalid MCP_ALLOWED_ORIGINS entry "${trimmed}": specify origin only (scheme + host + optional port).`,
    );
  }

  return origin;
}

/**
 * Builds the allowed Origin list for DNS-rebinding protection on Streamable HTTP.
 * - If `MCP_ALLOWED_ORIGINS` is explicitly configured, uses its comma-separated entries strictly.
 * - Otherwise defaults to `APP_URL` (if valid http/https) plus loopback origins (`localhost`, `127.0.0.1`, `[::1]`).
 */
export function parseAllowedOrigins(rawAllowedOrigins?: string, appUrl?: string): string[] {
  const entries = rawAllowedOrigins
    ?.split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

  if (entries && entries.length > 0) {
    return Array.from(new Set(entries.map((entry) => normalizeAllowedOriginPattern(entry))));
  }

  const defaults: string[] = [];
  const appOrigin = appUrl ? tryParseHttpOrigin(appUrl) : null;
  if (appOrigin) {
    defaults.push(appOrigin);
  }
  defaults.push(...DEFAULT_LOOPBACK_ORIGIN_PATTERNS);
  return Array.from(new Set(defaults));
}

/**
 * Validates an incoming HTTP `Origin` header value against the allowed origins/patterns.
 * Rejects `null`, non-HTTP(S) schemes, paths/userinfo, and unlisted hosts/ports.
 */
export function isOriginAllowed(originHeader: string, allowedOrigins: readonly string[]): boolean {
  const trimmed = originHeader.trim();
  if (
    !trimmed ||
    trimmed.toLowerCase() === "null" ||
    /[\s\r\n\0]/.test(trimmed) ||
    trimmed.includes("?") ||
    trimmed.includes("#")
  ) {
    return false;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.pathname !== "/" ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    trimmed.endsWith("/")
  ) {
    return false;
  }

  const candidateOrigin = parsed.origin;
  const candidateProtocol = parsed.protocol;
  const candidateHostname = parsed.hostname.toLowerCase();

  for (const allowed of allowedOrigins) {
    if (allowed.endsWith(":*")) {
      const patternBase = allowed.slice(0, -2);
      try {
        const patternUrl = new URL(patternBase);
        if (
          candidateProtocol === patternUrl.protocol &&
          candidateHostname === patternUrl.hostname.toLowerCase()
        ) {
          return true;
        }
      } catch {
        continue;
      }
    } else if (candidateOrigin === allowed) {
      return true;
    }
  }

  return false;
}

function parseIntegerInRange(
  raw: string | undefined,
  defaultValue: number,
  min: number,
  max: number,
  name: string,
  clamp = false,
): number {
  if (raw === undefined || raw.trim() === "") {
    return defaultValue;
  }
  if (!/^\d+$/.test(raw.trim())) {
    throw new Error(`${name} must be a non-negative integer, received "${raw}".`);
  }
  const value = Number.parseInt(raw.trim(), 10);
  if (!Number.isSafeInteger(value)) {
    throw new Error(`${name} must be a valid integer.`);
  }
  if (clamp) {
    return Math.min(max, Math.max(min, value));
  }
  if (value < min || value > max) {
    throw new Error(`${name} must be between ${min} and ${max}, received ${value}.`);
  }
  return value;
}

/**
 * Resolves Streamable HTTP MCP server configuration from environment variables.
 */
export function resolveMcpHttpConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): McpHttpServerConfig {
  const host = env.MCP_HTTP_HOST?.trim() || DEFAULT_MCP_HTTP_HOST;
  const port = parseIntegerInRange(
    env.MCP_HTTP_PORT,
    DEFAULT_MCP_HTTP_PORT,
    0,
    65_535,
    "MCP_HTTP_PORT",
  );

  const rawBaseUrl = env.RV_API_BASE_URL?.trim() || DEFAULT_MCP_API_BASE_URL;
  const apiBaseUrl = safeHttpUrlSchema.parse(rawBaseUrl).replace(/\/+$/, "");

  const timeoutMs = parseIntegerInRange(
    env.RV_MCP_TIMEOUT_MS,
    DEFAULT_MCP_TIMEOUT_MS,
    MIN_MCP_TIMEOUT_MS,
    MAX_MCP_TIMEOUT_MS,
    "RV_MCP_TIMEOUT_MS",
    true,
  );

  const maxRequestBodyBytes = parseIntegerInRange(
    env.MCP_HTTP_MAX_BODY_BYTES,
    DEFAULT_MCP_HTTP_MAX_BODY_BYTES,
    MIN_MCP_HTTP_MAX_BODY_BYTES,
    MAX_MCP_HTTP_MAX_BODY_BYTES,
    "MCP_HTTP_MAX_BODY_BYTES",
    true,
  );

  const allowedOrigins = parseAllowedOrigins(env.MCP_ALLOWED_ORIGINS, env.APP_URL);

  return {
    host,
    port,
    apiBaseUrl,
    timeoutMs,
    allowedOrigins,
    maxRequestBodyBytes,
  };
}
