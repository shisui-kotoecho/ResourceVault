import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  createResourceVaultMcpServer,
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  ResourceVaultApiError,
} from "@rv/mcp-core";
import { safeHttpUrlSchema } from "@rv/validation";
import {
  DEFAULT_MCP_HTTP_HOST,
  DEFAULT_MCP_HTTP_MAX_BODY_BYTES,
  DEFAULT_MCP_HTTP_PORT,
  DEFAULT_MCP_TIMEOUT_MS,
  extractBearerToken,
  isOriginAllowed,
  parseAllowedOrigins,
  redactSecrets,
  resolveMcpHttpConfigFromEnv,
} from "./env";

export interface CreateMcpHttpServerOptions {
  /** Base URL of the ResourceVault Web/API server (e.g. `http://127.0.0.1:3000` or `http://web:3000`). */
  readonly apiBaseUrl: string;
  /** Bind interface. Defaults to `127.0.0.1` (loopback-only unless explicitly overridden). */
  readonly host?: string;
  /** TCP port. Defaults to `3100`. Pass `0` for an ephemeral port in tests. */
  readonly port?: number;
  /** Per-request timeout in ms for upstream `/api/v1/*` calls. Defaults to `15000`. */
  readonly timeoutMs?: number;
  /** Optional explicit workspace UUID override; omit for multi-user PAT-pinned isolation. */
  readonly workspaceId?: string;
  /** Allowed `Origin` header origins/patterns for DNS-rebinding protection. */
  readonly allowedOrigins?: readonly string[];
  /** Maximum POST body size in bytes. Defaults to 1 MiB (`1048576`). */
  readonly maxRequestBodyBytes?: number;
  /** Optional custom fetch implementation for upstream `/api/v1/*` calls. */
  readonly fetch?: typeof globalThis.fetch;
  /** Built-in sliding-window rate limit for `POST /mcp` (default: 120 req / 60s per caller). Pass `false` to disable. */
  readonly rateLimit?: { readonly maxRequests: number; readonly windowMs: number } | false;
  /** Suppress diagnostic logs on stderr. */
  readonly silent?: boolean;
}

export interface McpHttpListenResult {
  readonly host: string;
  readonly port: number;
  readonly url: string;
  readonly mcpUrl: string;
  readonly healthUrl: string;
}

export interface McpHttpServerHandle {
  readonly server: Server;
  readonly url: string;
  listen(): Promise<McpHttpListenResult>;
  close(): Promise<void>;
}

const SECURITY_JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
} as const;

type ReadJsonBodyResult =
  | { readonly ok: true; readonly parsedBody: unknown }
  | { readonly ok: false; readonly reason: "too_large" | "invalid_json" | "aborted" };

function writeJsonResponse(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
  extraHeaders: Record<string, string> = {},
): void {
  if (res.headersSent) {
    return;
  }
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    ...SECURITY_JSON_HEADERS,
    "Content-Length": String(Buffer.byteLength(payload, "utf8")),
    ...extraHeaders,
  });
  res.end(payload);
}

function formatHostForUrl(host: string): string {
  if (host.includes(":") && !host.startsWith("[")) {
    return `[${host}]`;
  }
  return host;
}

function normalizePathname(rawUrl: string | undefined): string {
  try {
    const parsed = new URL(rawUrl ?? "/", "http://127.0.0.1");
    const trimmed = parsed.pathname.replace(/\/+$/, "");
    return trimmed || "/";
  } catch {
    return "/";
  }
}

function parseDeclaredContentLength(header: string | string[] | undefined): number | null {
  if (header === undefined) {
    return null;
  }
  const raw = Array.isArray(header) ? header[0] : header;
  if (!raw || !/^\s*\d+\s*$/.test(raw)) {
    return null;
  }
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

/**
 * Reads and JSON-parses an incoming HTTP POST body while enforcing a strict byte ceiling
 * on both declared `Content-Length` and streaming/chunked transfers without tearing down the
 * socket before a `413` + `Connection: close` response can be flushed.
 */
function readBoundedJsonBody(req: IncomingMessage, maxBytes: number): Promise<ReadJsonBodyResult> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const finish = (result: ReadJsonBodyResult): void => {
      if (settled) {
        return;
      }
      settled = true;
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
      req.off("aborted", onAborted);
      resolve(result);
    };

    const onData = (chunk: Buffer | string): void => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
      totalBytes += buf.byteLength;
      if (totalBytes > maxBytes) {
        req.pause();
        finish({ ok: false, reason: "too_large" });
        return;
      }
      chunks.push(buf);
    };

    const onEnd = (): void => {
      const rawText = Buffer.concat(chunks, totalBytes).toString("utf8");
      if (rawText.trim().length === 0) {
        finish({ ok: false, reason: "invalid_json" });
        return;
      }
      try {
        const parsedBody = JSON.parse(rawText) as unknown;
        finish({ ok: true, parsedBody });
      } catch {
        finish({ ok: false, reason: "invalid_json" });
      }
    };

    const onError = (): void => {
      finish({ ok: false, reason: "aborted" });
    };

    const onAborted = (): void => {
      finish({ ok: false, reason: "aborted" });
    };

    req.on("data", onData);
    req.once("end", onEnd);
    req.once("error", onError);
    req.once("aborted", onAborted);
  });
}

function writeUpstreamAuthErrorResponse(
  res: ServerResponse,
  error: unknown,
  silent: boolean,
): void {
  if (error instanceof ResourceVaultApiError) {
    const safeMessage = redactSecrets(error.message);
    if (error.statusCode === 401) {
      writeJsonResponse(
        res,
        401,
        {
          error: {
            code: "UNAUTHORIZED",
            message: safeMessage || "API token is invalid, expired, or revoked.",
          },
        },
        { "WWW-Authenticate": 'Bearer realm="resourcevault-mcp"' },
      );
      return;
    }

    if (error.statusCode === 403) {
      writeJsonResponse(res, 403, {
        error: {
          code: "FORBIDDEN",
          message: safeMessage || "Access denied for this API token.",
        },
      });
      return;
    }

    if (error.statusCode === 429) {
      writeJsonResponse(res, 429, {
        error: {
          code: "RATE_LIMITED",
          message: safeMessage || "Upstream rate limit exceeded. Please retry later.",
        },
      });
      return;
    }

    if (error.statusCode === 504) {
      writeJsonResponse(res, 504, {
        error: {
          code: "GATEWAY_TIMEOUT",
          message: safeMessage || "Upstream authentication request timed out.",
        },
      });
      return;
    }

    if (error.statusCode === 0) {
      if (!silent) {
        process.stderr.write(`[${MCP_SERVER_NAME}] Upstream auth network error: ${safeMessage}\n`);
      }
      writeJsonResponse(res, 502, {
        error: {
          code: "BAD_GATEWAY",
          message: "Unable to reach ResourceVault API server for authentication.",
        },
      });
      return;
    }

    if (error.statusCode >= 500) {
      if (!silent) {
        process.stderr.write(
          `[${MCP_SERVER_NAME}] Upstream auth server error (${error.statusCode}): ${safeMessage}\n`,
        );
      }
      writeJsonResponse(res, 503, {
        error: {
          code: "SERVICE_UNAVAILABLE",
          message: "ResourceVault API authentication service is temporarily unavailable.",
        },
      });
      return;
    }

    writeJsonResponse(res, 502, {
      error: {
        code: "BAD_GATEWAY",
        message: "Upstream authentication check failed.",
      },
    });
    return;
  }

  if (!silent) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(
      `[${MCP_SERVER_NAME}] Unexpected upstream auth error: ${redactSecrets(message)}\n`,
    );
  }
  writeJsonResponse(res, 502, {
    error: {
      code: "BAD_GATEWAY",
      message: "Upstream authentication check failed.",
    },
  });
}

/**
 * Creates a stateless, per-request authenticated Streamable HTTP MCP server over Node's `node:http`.
 *
 * Security controls enforced before touching MCP transport:
 * 1. `Origin` header validation against normalized `allowedOrigins` (DNS-rebinding protection -> `403`).
 * 2. Mandatory `Authorization: Bearer rv_...` syntax validation (`>= 16` chars -> `401`).
 * 3. Bounded POST body reading (default 1 MiB cap on both `Content-Length` and chunked streams -> `413` + `Connection: close`).
 * 4. Upstream PAT verification via `GET /api/v1/me` (`created.client.getMe()`) BEFORE connecting MCP transport
 *    so forged, expired, or revoked PATs receive immediate HTTP `401` even on `initialize` and `tools/list`.
 * 5. Per-request isolated `McpServer` + stateless `StreamableHTTPServerTransport({ sessionIdGenerator: undefined })`
 *    forwarding strictly the caller's Bearer token to `/api/v1/*` (zero shared credentials).
 * 6. `GET /health` exposes only service liveness metadata (zero private workspace data).
 */
const DEFAULT_MCP_RATE_LIMIT = {
  maxRequests: 120,
  windowMs: 60_000,
} as const;

const MAX_RATE_LIMIT_KEYS = 5_000;

function createMcpSlidingWindowLimiter(maxRequests: number, windowMs: number) {
  const buckets = new Map<string, number[]>();

  return (key: string): { readonly allowed: boolean; readonly retryAfterSeconds: number } => {
    const now = Date.now();
    const cutoff = now - windowMs;
    const existing = buckets.get(key);
    const active = existing ? existing.filter((ts) => ts > cutoff) : [];

    if (active.length >= maxRequests) {
      buckets.delete(key);
      buckets.set(key, active);
      const oldest = active[0] ?? now;
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((oldest + windowMs - now) / 1000)),
      };
    }

    active.push(now);
    buckets.delete(key);
    buckets.set(key, active);

    if (buckets.size > MAX_RATE_LIMIT_KEYS) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey !== undefined) {
        buckets.delete(oldestKey);
      }
    }

    return { allowed: true, retryAfterSeconds: 0 };
  };
}

export function createMcpHttpServer(options: CreateMcpHttpServerOptions): McpHttpServerHandle {
  const apiBaseUrl = safeHttpUrlSchema.parse(options.apiBaseUrl).replace(/\/+$/, "");
  const configuredHost = options.host?.trim() || DEFAULT_MCP_HTTP_HOST;
  const configuredPort = options.port ?? DEFAULT_MCP_HTTP_PORT;
  const timeoutMs = options.timeoutMs ?? DEFAULT_MCP_TIMEOUT_MS;
  const maxRequestBodyBytes = options.maxRequestBodyBytes ?? DEFAULT_MCP_HTTP_MAX_BODY_BYTES;
  const checkRateLimit =
    options.rateLimit === false
      ? null
      : createMcpSlidingWindowLimiter(
          options.rateLimit?.maxRequests ?? DEFAULT_MCP_RATE_LIMIT.maxRequests,
          options.rateLimit?.windowMs ?? DEFAULT_MCP_RATE_LIMIT.windowMs,
        );
  const allowedOrigins =
    options.allowedOrigins && options.allowedOrigins.length > 0
      ? parseAllowedOrigins(options.allowedOrigins.join(","))
      : parseAllowedOrigins(undefined, undefined);

  if (!Number.isInteger(configuredPort) || configuredPort < 0 || configuredPort > 65_535) {
    throw new Error(`Invalid MCP HTTP port: ${configuredPort}. Expected integer 0..65535.`);
  }
  if (!Number.isInteger(maxRequestBodyBytes) || maxRequestBodyBytes <= 0) {
    throw new Error(`Invalid maxRequestBodyBytes: ${maxRequestBodyBytes}.`);
  }

  let currentHost = configuredHost;
  let currentPort = configuredPort;

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const pathname = normalizePathname(req.url);
    const method = (req.method ?? "GET").toUpperCase();

    // 1. Public liveness probe (zero private data)
    if (pathname === "/health") {
      if (method !== "GET") {
        writeJsonResponse(
          res,
          405,
          {
            error: {
              code: "METHOD_NOT_ALLOWED",
              message: "Method not allowed. Use GET /health.",
            },
          },
          { Allow: "GET" },
        );
        return;
      }

      writeJsonResponse(res, 200, {
        status: "ok",
        service: MCP_SERVER_NAME,
        transport: "streamable-http",
      });
      return;
    }

    // 2. Reject unknown routes
    if (pathname !== "/mcp") {
      writeJsonResponse(res, 404, {
        error: {
          code: "NOT_FOUND",
          message: "Endpoint not found. Use POST /mcp or GET /health.",
        },
      });
      return;
    }

    // 3. DNS-rebinding / Origin header protection (whenever Origin header is present)
    const rawOrigin = req.headers.origin;
    if (rawOrigin !== undefined) {
      if (typeof rawOrigin !== "string" || !isOriginAllowed(rawOrigin, allowedOrigins)) {
        writeJsonResponse(res, 403, {
          error: {
            code: "FORBIDDEN_ORIGIN",
            message: "Origin header is not allowed.",
          },
        });
        return;
      }
    }

    // 4. Mandatory Bearer PAT format check on EVERY /mcp request BEFORE touching MCP transport
    const callerToken = extractBearerToken(req.headers.authorization);
    if (!callerToken) {
      if (checkRateLimit) {
        const ipKey = `ip:${req.socket.remoteAddress ?? "unknown"}`;
        const decision = checkRateLimit(ipKey);
        if (!decision.allowed) {
          writeJsonResponse(
            res,
            429,
            {
              error: {
                code: "RATE_LIMITED",
                message: "Too many MCP requests. Please retry later.",
              },
            },
            { "Retry-After": String(decision.retryAfterSeconds) },
          );
          return;
        }
      }
      writeJsonResponse(
        res,
        401,
        {
          error: {
            code: "UNAUTHORIZED",
            message: "Missing or invalid Bearer API token (rv_...).",
          },
        },
        { "WWW-Authenticate": 'Bearer realm="resourcevault-mcp"' },
      );
      return;
    }

    // 4b. Built-in zero-Redis sliding-window rate limit per hashed caller token
    if (checkRateLimit) {
      const tokenFingerprint = createHash("sha256").update(callerToken).digest("hex").slice(0, 24);
      const decision = checkRateLimit(`pat:${tokenFingerprint}`);
      if (!decision.allowed) {
        writeJsonResponse(
          res,
          429,
          {
            error: {
              code: "RATE_LIMITED",
              message: "Too many MCP requests. Please retry later.",
            },
          },
          { "Retry-After": String(decision.retryAfterSeconds) },
        );
        return;
      }
    }

    // 5. Stateless Streamable HTTP supports POST only; return spec-compliant 405 on GET/DELETE/etc.
    if (method !== "POST") {
      writeJsonResponse(
        res,
        405,
        {
          error: {
            code: "METHOD_NOT_ALLOWED",
            message:
              "Method not allowed. Stateless Streamable HTTP MCP accepts POST /mcp requests only.",
          },
        },
        { Allow: "POST" },
      );
      return;
    }

    // 6. Enforce request body cap (declared Content-Length + streaming/chunked bytes) with Connection: close on 413
    const declaredLength = parseDeclaredContentLength(req.headers["content-length"]);
    if (declaredLength !== null && declaredLength > maxRequestBodyBytes) {
      writeJsonResponse(
        res,
        413,
        {
          error: {
            code: "PAYLOAD_TOO_LARGE",
            message: `Request body exceeds maximum allowed size of ${maxRequestBodyBytes} bytes.`,
          },
        },
        { Connection: "close" },
      );
      return;
    }

    const bodyResult = await readBoundedJsonBody(req, maxRequestBodyBytes);
    if (!bodyResult.ok) {
      if (bodyResult.reason === "too_large") {
        writeJsonResponse(
          res,
          413,
          {
            error: {
              code: "PAYLOAD_TOO_LARGE",
              message: `Request body exceeds maximum allowed size of ${maxRequestBodyBytes} bytes.`,
            },
          },
          { Connection: "close" },
        );
        return;
      }
      if (bodyResult.reason === "invalid_json") {
        writeJsonResponse(res, 400, {
          jsonrpc: "2.0",
          error: {
            code: -32700,
            message: "Parse error: Invalid JSON",
          },
          id: null,
        });
        return;
      }
      return;
    }

    // 7. Create isolated per-request MCP server bound strictly to caller's Bearer token
    const created = createResourceVaultMcpServer({
      apiBaseUrl,
      apiToken: callerToken,
      timeoutMs,
      ...(options.workspaceId !== undefined ? { workspaceId: options.workspaceId } : {}),
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });

    // 8. Preflight upstream PAT authentication via GET /api/v1/me BEFORE touching MCP handlers
    //    (also primes workspaceId cache inside ResourceVaultHttpClient for zero extra round-trips)
    try {
      await created.client.getMe();
    } catch (error) {
      void created.server.close().catch(() => {});
      writeUpstreamAuthErrorResponse(res, error, Boolean(options.silent));
      return;
    }

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
      maxRequestBodySize: maxRequestBodyBytes,
    });

    let cleanedUp = false;
    const cleanup = (): void => {
      if (cleanedUp) {
        return;
      }
      cleanedUp = true;
      void transport.close().catch(() => {});
      void created.server.close().catch(() => {});
    };

    res.once("close", cleanup);
    res.once("finish", cleanup);

    try {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      await created.server.connect(transport);
      await transport.handleRequest(req, res, bodyResult.parsedBody);
    } catch (error) {
      if (!options.silent) {
        const message = error instanceof Error ? error.message : String(error);
        process.stderr.write(
          `[${MCP_SERVER_NAME}] HTTP request error: ${redactSecrets(message)}\n`,
        );
      }
      writeJsonResponse(res, 500, {
        error: {
          code: "INTERNAL_ERROR",
          message: "Internal MCP HTTP transport error.",
        },
      });
    } finally {
      if (res.writableEnded) {
        cleanup();
      }
    }
  };

  const server = createServer((req, res) => {
    void handleRequest(req, res).catch((error) => {
      if (!options.silent) {
        const message = error instanceof Error ? error.message : String(error);
        process.stderr.write(
          `[${MCP_SERVER_NAME}] Unhandled HTTP error: ${redactSecrets(message)}\n`,
        );
      }
      writeJsonResponse(res, 500, {
        error: {
          code: "INTERNAL_ERROR",
          message: "Internal MCP HTTP transport error.",
        },
      });
    });
  });

  const buildUrl = (): string => `http://${formatHostForUrl(currentHost)}:${currentPort}`;

  const listen = (): Promise<McpHttpListenResult> =>
    new Promise((resolve, reject) => {
      const onError = (error: Error): void => {
        server.off("listening", onListening);
        reject(error);
      };

      const onListening = (): void => {
        server.off("error", onError);
        const addr = server.address();
        if (addr && typeof addr === "object") {
          const info = addr as AddressInfo;
          currentHost = info.address;
          currentPort = info.port;
        }
        const url = buildUrl();
        resolve({
          host: currentHost,
          port: currentPort,
          url,
          mcpUrl: `${url}/mcp`,
          healthUrl: `${url}/health`,
        });
      };

      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(configuredPort, configuredHost);
    });

  const close = (): Promise<void> =>
    new Promise((resolve, reject) => {
      if (!server.listening) {
        resolve();
        return;
      }
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
      if (typeof server.closeIdleConnections === "function") {
        server.closeIdleConnections();
      }
    });

  return {
    server,
    get url(): string {
      return buildUrl();
    },
    listen,
    close,
  };
}

/**
 * Resolves configuration from environment (with optional overrides) and starts the Streamable HTTP MCP server.
 */
export async function startMcpHttpServer(
  options: Partial<CreateMcpHttpServerOptions> & { readonly env?: NodeJS.ProcessEnv } = {},
): Promise<McpHttpServerHandle> {
  const envConfig = resolveMcpHttpConfigFromEnv(options.env ?? process.env);

  const handle = createMcpHttpServer({
    apiBaseUrl: options.apiBaseUrl ?? envConfig.apiBaseUrl,
    host: options.host ?? envConfig.host,
    port: options.port ?? envConfig.port,
    timeoutMs: options.timeoutMs ?? envConfig.timeoutMs,
    allowedOrigins: options.allowedOrigins ?? envConfig.allowedOrigins,
    maxRequestBodyBytes: options.maxRequestBodyBytes ?? envConfig.maxRequestBodyBytes,
    ...(options.workspaceId !== undefined ? { workspaceId: options.workspaceId } : {}),
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.silent !== undefined ? { silent: options.silent } : {}),
  });

  const bound = await handle.listen();
  if (!options.silent) {
    process.stderr.write(
      `[${MCP_SERVER_NAME}] v${MCP_SERVER_VERSION} listening on ${bound.mcpUrl} (health: ${bound.healthUrl}) -> API ${options.apiBaseUrl ?? envConfig.apiBaseUrl}\n`,
    );
  }

  return handle;
}
