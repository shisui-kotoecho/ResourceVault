#!/usr/bin/env node
import { MCP_SERVER_NAME, MCP_SERVER_VERSION } from "@rv/mcp-core";
import { parseMcpTransport, redactSecrets, type McpTransportMode } from "./env";
import { startMcpHttpServer } from "./http";
import { startStdioMcpServer } from "./stdio";

interface ParsedCliArgs {
  readonly help: boolean;
  readonly version: boolean;
  readonly transport?: string;
  readonly host?: string;
  readonly port?: string;
  readonly apiUrl?: string;
}

const HELP_TEXT = `${MCP_SERVER_NAME} v${MCP_SERVER_VERSION}
ResourceVault Model Context Protocol (MCP) Server
Communicates exclusively with ResourceVault over authenticated HTTP (/api/v1/*).

Usage:
  resourcevault-mcp [options]

Options:
  -t, --transport <mode>   Transport mode: "stdio" (default) or "http" ("streamable-http")
      --host <host>        Bind host for HTTP mode (default: MCP_HTTP_HOST or 127.0.0.1)
      --port <port>        Bind port for HTTP mode (default: MCP_HTTP_PORT or 3100)
      --api-url <url>      ResourceVault API base URL (default: RV_API_BASE_URL or http://127.0.0.1:3000)
  -v, --version            Print server version and exit
  -h, --help               Show this help text and exit

Environment Variables:
  MCP_TRANSPORT            Transport mode ("stdio" | "http", default: "stdio")
  RV_API_BASE_URL          ResourceVault base URL (default: http://127.0.0.1:3000)
  RV_API_TOKEN             Scoped Personal Access Token (rv_...) — required for stdio mode
  RV_WORKSPACE_ID          Optional workspace UUID (stdio defaults to the PAT-pinned workspace)
  RV_MCP_TIMEOUT_MS        Upstream HTTP request timeout in ms (1000..60000, default: 15000)
  MCP_HTTP_HOST            HTTP bind host (default: 127.0.0.1)
  MCP_HTTP_PORT            HTTP bind port (default: 3100)
  MCP_HTTP_MAX_BODY_BYTES  Max HTTP POST body size in bytes (1024..10485760, default: 1048576)
  MCP_ALLOWED_ORIGINS      Comma-separated allowed Origin allowlist for HTTP DNS-rebinding defense
  APP_URL                  Fallback origin added to default HTTP Origin allowlist
`;

function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  let help = false;
  let version = false;
  let transport: string | undefined;
  let host: string | undefined;
  let port: string | undefined;
  let apiUrl: string | undefined;

  const readOptionValue = (index: number, flag: string): string => {
    const next = argv[index + 1];
    if (!next || next.startsWith("-")) {
      throw new Error(`Missing value for CLI option "${flag}".`);
    }
    return next;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) {
      continue;
    }

    if (arg === "-h" || arg === "--help") {
      help = true;
    } else if (arg === "-v" || arg === "--version") {
      version = true;
    } else if (arg === "-t" || arg === "--transport") {
      transport = readOptionValue(i, arg);
      i += 1;
    } else if (arg.startsWith("--transport=")) {
      transport = arg.slice("--transport=".length);
    } else if (arg === "--host") {
      host = readOptionValue(i, arg);
      i += 1;
    } else if (arg.startsWith("--host=")) {
      host = arg.slice("--host=".length);
    } else if (arg === "--port") {
      port = readOptionValue(i, arg);
      i += 1;
    } else if (arg.startsWith("--port=")) {
      port = arg.slice("--port=".length);
    } else if (arg === "--api-url") {
      apiUrl = readOptionValue(i, arg);
      i += 1;
    } else if (arg.startsWith("--api-url=")) {
      apiUrl = arg.slice("--api-url=".length);
    } else {
      throw new Error(`Unknown CLI argument: "${arg}". Run with --help for usage.`);
    }
  }

  return {
    help,
    version,
    ...(transport !== undefined ? { transport } : {}),
    ...(host !== undefined ? { host } : {}),
    ...(port !== undefined ? { port } : {}),
    ...(apiUrl !== undefined ? { apiUrl } : {}),
  };
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));

  if (args.help) {
    process.stderr.write(HELP_TEXT);
    return;
  }

  if (args.version) {
    process.stderr.write(`${MCP_SERVER_NAME} ${MCP_SERVER_VERSION}\n`);
    return;
  }

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...(args.host !== undefined ? { MCP_HTTP_HOST: args.host } : {}),
    ...(args.port !== undefined ? { MCP_HTTP_PORT: args.port } : {}),
    ...(args.apiUrl !== undefined ? { RV_API_BASE_URL: args.apiUrl } : {}),
  };

  const transportMode: McpTransportMode = parseMcpTransport(args.transport ?? env.MCP_TRANSPORT);

  let shutdownHandler: (() => Promise<void>) | null = null;
  let shuttingDown = false;

  const handleSignal = (signal: NodeJS.Signals): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    process.stderr.write(`[${MCP_SERVER_NAME}] Received ${signal}, shutting down...\n`);
    const closePromise = shutdownHandler ? shutdownHandler() : Promise.resolve();
    void closePromise
      .catch((error) => {
        const message = error instanceof Error ? error.message : String(error);
        process.stderr.write(
          `[${MCP_SERVER_NAME}] Error during shutdown: ${redactSecrets(message)}\n`,
        );
      })
      .finally(() => {
        process.exit(0);
      });
  };

  process.once("SIGINT", () => handleSignal("SIGINT"));
  process.once("SIGTERM", () => handleSignal("SIGTERM"));

  if (transportMode === "stdio") {
    const running = await startStdioMcpServer({ env });
    shutdownHandler = () => running.close();
    return;
  }

  const httpServer = await startMcpHttpServer({ env });
  shutdownHandler = () => httpServer.close();
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`[${MCP_SERVER_NAME}] Fatal startup error: ${redactSecrets(message)}\n`);
  process.exit(1);
});
