import { safeHttpUrlSchema, uuidSchema } from "@rv/validation";

export const MCP_SERVER_NAME = "resourcevault-mcp" as const;
export const MCP_SERVER_VERSION = "0.1.0" as const;

export const DEFAULT_API_BASE_URL = "http://127.0.0.1:3000" as const;
export const DEFAULT_MCP_TIMEOUT_MS = 15_000;
export const MIN_MCP_TIMEOUT_MS = 1_000;
export const MAX_MCP_TIMEOUT_MS = 60_000;
export const MIN_API_TOKEN_LENGTH = 16;

export interface McpClientConfig {
  readonly apiBaseUrl: string;
  readonly apiToken: string;
  readonly workspaceId?: string;
  readonly timeoutMs?: number;
}

export interface ResolvedMcpClientConfig {
  readonly apiBaseUrl: string;
  readonly apiToken: string;
  readonly workspaceId?: string;
  readonly timeoutMs: number;
}

const RV_TOKEN_PATTERN = /(?<![A-Za-z0-9])rv_[A-Za-z0-9._-]{4,}/g;

/**
 * Replaces any accidental occurrence of the raw API token or any rv_-prefixed
 * token pattern in a string with [REDACTED].
 */
export function redactSecret(text: string, secret: string): string {
  if (!text) {
    return text;
  }
  const withoutExact = secret ? text.split(secret).join("[REDACTED]") : text;
  return withoutExact.replace(RV_TOKEN_PATTERN, "[REDACTED]");
}

/**
 * Validates and normalizes MCP HTTP API client configuration.
 * MCP packages communicate exclusively over authenticated HTTP (/api/v1/*)
 * and never connect to PostgreSQL directly.
 */
export function validateMcpClientConfig(config: McpClientConfig): ResolvedMcpClientConfig {
  if (!config || typeof config !== "object") {
    throw new Error("ResourceVault MCP configuration must be an object.");
  }

  const parsedUrl = safeHttpUrlSchema.safeParse(config.apiBaseUrl);
  if (!parsedUrl.success) {
    throw new Error(
      "Invalid apiBaseUrl: must be a valid http:// or https:// URL (e.g. http://127.0.0.1:3000).",
    );
  }
  const apiBaseUrl = parsedUrl.data.replace(/\/+$/, "");

  if (typeof config.apiToken !== "string") {
    throw new Error(
      "ResourceVault MCP apiToken is required and must be a Personal Access Token starting with 'rv_'.",
    );
  }
  const apiToken = config.apiToken.trim();
  if (apiToken.length === 0) {
    throw new Error(
      "ResourceVault MCP apiToken is required and must be a Personal Access Token starting with 'rv_'.",
    );
  }
  if (!apiToken.startsWith("rv_")) {
    throw new Error("ResourceVault MCP apiToken must start with the 'rv_' prefix.");
  }
  if (apiToken.length < MIN_API_TOKEN_LENGTH) {
    throw new Error(
      `ResourceVault MCP apiToken must be at least ${MIN_API_TOKEN_LENGTH} characters long.`,
    );
  }
  if (/[\r\n\s]/.test(apiToken)) {
    throw new Error(
      "ResourceVault MCP apiToken must not contain whitespace or control characters.",
    );
  }

  let workspaceId: string | undefined;
  if (config.workspaceId !== undefined) {
    const trimmedWorkspaceId =
      typeof config.workspaceId === "string" ? config.workspaceId.trim() : config.workspaceId;
    const parsedWorkspaceId = uuidSchema.safeParse(trimmedWorkspaceId);
    if (!parsedWorkspaceId.success) {
      throw new Error("Invalid workspaceId: must be a valid UUID.");
    }
    workspaceId = parsedWorkspaceId.data;
  }

  let timeoutMs = DEFAULT_MCP_TIMEOUT_MS;
  if (config.timeoutMs !== undefined) {
    if (typeof config.timeoutMs !== "number" || !Number.isFinite(config.timeoutMs)) {
      throw new Error("Invalid timeoutMs: must be a finite number in milliseconds.");
    }
    timeoutMs = Math.min(
      MAX_MCP_TIMEOUT_MS,
      Math.max(MIN_MCP_TIMEOUT_MS, Math.trunc(config.timeoutMs)),
    );
  }

  return {
    apiBaseUrl,
    apiToken,
    ...(workspaceId !== undefined ? { workspaceId } : {}),
    timeoutMs,
  };
}

/**
 * Resolves and validates MCP client configuration from environment variables.
 *
 * Supported variables:
 * - RV_API_BASE_URL (default: http://127.0.0.1:3000)
 * - RV_API_TOKEN (required, rv_-prefixed PAT)
 * - RV_WORKSPACE_ID (optional UUID override)
 * - RV_MCP_TIMEOUT_MS (optional timeout in ms, clamped to 1,000..60,000, default 15,000)
 */
export function resolveMcpClientConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): ResolvedMcpClientConfig {
  const rawBaseUrl = env.RV_API_BASE_URL?.trim();
  const apiBaseUrl = rawBaseUrl && rawBaseUrl.length > 0 ? rawBaseUrl : DEFAULT_API_BASE_URL;

  const rawToken = env.RV_API_TOKEN?.trim() ?? "";
  if (rawToken.length === 0) {
    throw new Error(
      "RV_API_TOKEN environment variable is required and must start with the 'rv_' prefix.",
    );
  }

  const rawWorkspaceId = env.RV_WORKSPACE_ID?.trim();
  const workspaceId = rawWorkspaceId && rawWorkspaceId.length > 0 ? rawWorkspaceId : undefined;

  let timeoutMs: number | undefined;
  const rawTimeout = env.RV_MCP_TIMEOUT_MS?.trim();
  if (rawTimeout && rawTimeout.length > 0) {
    const parsedTimeout = Number(rawTimeout);
    if (!Number.isFinite(parsedTimeout)) {
      throw new Error("RV_MCP_TIMEOUT_MS environment variable must be a valid finite number.");
    }
    timeoutMs = parsedTimeout;
  }

  return validateMcpClientConfig({
    apiBaseUrl,
    apiToken: rawToken,
    ...(workspaceId !== undefined ? { workspaceId } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  });
}
