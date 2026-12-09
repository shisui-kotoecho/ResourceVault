export {
  DEFAULT_API_BASE_URL,
  DEFAULT_MCP_TIMEOUT_MS,
  MAX_MCP_TIMEOUT_MS,
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  MIN_API_TOKEN_LENGTH,
  MIN_MCP_TIMEOUT_MS,
  resolveMcpClientConfigFromEnv,
  validateMcpClientConfig,
  type McpClientConfig,
  type ResolvedMcpClientConfig,
} from "./config";

export {
  ResourceVaultApiError,
  ResourceVaultHttpClient,
  type CreateCollectionApiInput,
  type CreateResourceApiInput,
  type CreateTagApiInput,
  type ExportResourcesResult,
  type McpActorProfileDto,
  type McpActorWorkspaceSummaryDto,
  type ResourceVaultApiErrorOptions,
  type ResourceVaultHttpClientOptions,
  type UpdateCollectionApiInput,
  type UpdateResourceApiInput,
} from "./http-client";

export { MCP_TOOL_NAMES, registerResourceVaultTools, type McpToolName } from "./tools";

export {
  createResourceVaultMcpServer,
  type CreatedResourceVaultMcpServer,
  type CreateResourceVaultMcpServerOptions,
} from "./server";
