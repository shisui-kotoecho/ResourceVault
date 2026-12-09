import { MCP_SERVER_NAME, MCP_SERVER_VERSION, MCP_TOOL_NAMES } from "@rv/mcp-core";

export function describeMcpServer(): string {
  return `${MCP_SERVER_NAME} v${MCP_SERVER_VERSION} (${MCP_TOOL_NAMES.length} tools; stdio & Streamable HTTP over /api/v1/*)`;
}

export {
  createResourceVaultMcpServer,
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  MCP_TOOL_NAMES,
  resolveMcpClientConfigFromEnv,
  ResourceVaultApiError,
  ResourceVaultHttpClient,
  validateMcpClientConfig,
  type CreatedResourceVaultMcpServer,
  type CreateResourceVaultMcpServerOptions,
  type McpClientConfig,
  type ResolvedMcpClientConfig,
} from "@rv/mcp-core";

export {
  DEFAULT_LOOPBACK_ORIGIN_PATTERNS,
  DEFAULT_MCP_API_BASE_URL,
  DEFAULT_MCP_HTTP_HOST,
  DEFAULT_MCP_HTTP_MAX_BODY_BYTES,
  DEFAULT_MCP_HTTP_PORT,
  DEFAULT_MCP_TIMEOUT_MS,
  extractBearerToken,
  isOriginAllowed,
  MAX_MCP_HTTP_MAX_BODY_BYTES,
  MAX_MCP_TIMEOUT_MS,
  MIN_MCP_HTTP_MAX_BODY_BYTES,
  MIN_MCP_TIMEOUT_MS,
  MIN_RV_TOKEN_LENGTH,
  parseAllowedOrigins,
  parseMcpTransport,
  redactSecrets,
  resolveMcpHttpConfigFromEnv,
  type McpHttpServerConfig,
  type McpTransportMode,
} from "./env";

export {
  startStdioMcpServer,
  type StartedStdioMcpServer,
  type StartStdioMcpServerOptions,
} from "./stdio";

export {
  createMcpHttpServer,
  startMcpHttpServer,
  type CreateMcpHttpServerOptions,
  type McpHttpListenResult,
  type McpHttpServerHandle,
} from "./http";
