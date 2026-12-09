import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  validateMcpClientConfig,
  type McpClientConfig,
} from "./config";
import { ResourceVaultHttpClient } from "./http-client";
import { MCP_TOOL_NAMES, registerResourceVaultTools } from "./tools";

export interface CreateResourceVaultMcpServerOptions extends McpClientConfig {
  readonly fetch?: typeof globalThis.fetch;
  readonly serverName?: string;
  readonly serverVersion?: string;
}

export interface CreatedResourceVaultMcpServer {
  readonly server: McpServer;
  readonly client: ResourceVaultHttpClient;
  readonly toolNames: typeof MCP_TOOL_NAMES;
  readonly apiBaseUrl: string;
  readonly workspaceId?: string;
  readonly timeoutMs: number;
}

/**
 * Creates a configured ResourceVault MCP server backed exclusively by the
 * authenticated ResourceVault HTTP API (/api/v1/*).
 */
export function createResourceVaultMcpServer(
  options: CreateResourceVaultMcpServerOptions,
): CreatedResourceVaultMcpServer {
  const resolved = validateMcpClientConfig(options);
  const client = new ResourceVaultHttpClient({
    ...resolved,
    ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
  });

  const server = new McpServer(
    {
      name: options.serverName ?? MCP_SERVER_NAME,
      version: options.serverVersion ?? MCP_SERVER_VERSION,
    },
    {
      capabilities: {
        tools: {},
      },
      instructions:
        "ResourceVault MCP server. All operations execute via authenticated HTTP requests against /api/v1/* with workspace RBAC, PAT scope intersection, optimistic concurrency, and destructive action confirmation guards.",
    },
  );

  registerResourceVaultTools(server, client, resolved.apiToken);

  return {
    server,
    client,
    toolNames: MCP_TOOL_NAMES,
    apiBaseUrl: resolved.apiBaseUrl,
    ...(resolved.workspaceId !== undefined ? { workspaceId: resolved.workspaceId } : {}),
    timeoutMs: resolved.timeoutMs,
  };
}
