import type { Readable, Writable } from "node:stream";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  createResourceVaultMcpServer,
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  resolveMcpClientConfigFromEnv,
  validateMcpClientConfig,
  type CreatedResourceVaultMcpServer,
  type McpClientConfig,
  type ResolvedMcpClientConfig,
} from "@rv/mcp-core";

export interface StartStdioMcpServerOptions {
  /** Explicit client config. When omitted, resolved from `env` (or `process.env`). */
  readonly config?: McpClientConfig;
  /** Environment map used when `config` is omitted. Defaults to `process.env`. */
  readonly env?: NodeJS.ProcessEnv;
  /** Optional custom stdin stream (useful in automated tests). */
  readonly stdin?: Readable;
  /** Optional custom stdout stream (useful in automated tests). */
  readonly stdout?: Writable;
  /** Optional custom fetch implementation passed to the HTTP API client. */
  readonly fetch?: typeof globalThis.fetch;
  /** Suppress startup diagnostic message on stderr. */
  readonly silent?: boolean;
}

export interface StartedStdioMcpServer {
  readonly server: CreatedResourceVaultMcpServer["server"];
  readonly client: CreatedResourceVaultMcpServer["client"];
  readonly transport: StdioServerTransport;
  readonly config: ResolvedMcpClientConfig;
  close(): Promise<void>;
}

/**
 * Starts the ResourceVault MCP server over the standard stdio JSON-RPC transport.
 *
 * CRITICAL: Never writes anything to `process.stdout` — stdout is reserved exclusively
 * for JSON-RPC protocol frames. All diagnostics go strictly to `process.stderr`.
 */
export async function startStdioMcpServer(
  options: StartStdioMcpServerOptions = {},
): Promise<StartedStdioMcpServer> {
  const resolvedConfig = options.config
    ? validateMcpClientConfig(options.config)
    : resolveMcpClientConfigFromEnv(options.env ?? process.env);

  const created = createResourceVaultMcpServer({
    apiBaseUrl: resolvedConfig.apiBaseUrl,
    apiToken: resolvedConfig.apiToken,
    timeoutMs: resolvedConfig.timeoutMs,
    ...(resolvedConfig.workspaceId !== undefined
      ? { workspaceId: resolvedConfig.workspaceId }
      : {}),
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });

  const transport = new StdioServerTransport(options.stdin, options.stdout);
  await created.server.connect(transport);

  if (!options.silent) {
    const workspaceNote = resolvedConfig.workspaceId
      ? ` workspace=${resolvedConfig.workspaceId}`
      : " workspace=auto(token-pinned)";
    process.stderr.write(
      `[${MCP_SERVER_NAME}] v${MCP_SERVER_VERSION} ready on stdio -> ${resolvedConfig.apiBaseUrl}${workspaceNote}\n`,
    );
  }

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) {
      return;
    }
    closed = true;
    await Promise.allSettled([transport.close(), created.server.close()]);
  };

  return {
    server: created.server,
    client: created.client,
    transport,
    config: resolvedConfig,
    close,
  };
}
