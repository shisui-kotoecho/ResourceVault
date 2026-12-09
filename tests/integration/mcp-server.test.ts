import { randomUUID } from "node:crypto";
import {
  Agent as HttpAgent,
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { PassThrough } from "node:stream";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ReadBuffer, serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { CallToolResult, JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import {
  ApiServiceError,
  CollectionService,
  fail,
  getCurrentActorProfile,
  ImportExportService,
  ok,
  ResourceService,
  SearchService,
  TagService,
  WorkspaceService,
} from "@rv/api";
import {
  ApiTokenService,
  AuthError,
  ConsoleEmailProvider,
  createAuth,
  requireActorFromHeaders,
  type AuthInstance,
} from "@rv/auth";
import { parseServerEnv } from "@rv/config";
import { and, eq, schema } from "@rv/database";
import { createTestDatabase, type TestDatabaseHandle } from "@rv/database/testing";
import {
  createMcpHttpServer,
  MCP_SERVER_NAME,
  MCP_TOOL_NAMES,
  redactSecrets,
  startStdioMcpServer,
  type McpHttpServerHandle,
} from "@rv/mcp";
import type { ActorContext, CollectionDto, ResourceDto, TagDto } from "@rv/types";
import {
  createCollectionSchema,
  createResourceSchema,
  createTagSchema,
  exportQuerySchema,
  resourceListQuerySchema,
  toggleArchiveSchema,
  toggleFavoriteSchema,
  updateCollectionSchema,
  updateResourceSchema,
  uuidSchema,
} from "@rv/validation";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const APP_BASE_URL = "http://localhost:3000";

interface TestUser {
  readonly actor: ActorContext;
  readonly personalWorkspaceId: string;
}

interface ParsedToolError {
  readonly error: {
    readonly code: string;
    readonly statusCode?: number;
    readonly message: string;
    readonly details?: unknown;
  };
}

function extractCookieHeader(response: Response): string {
  const getSetCookie = (response.headers as Headers & { getSetCookie?: () => string[] })
    .getSetCookie;
  const cookies = getSetCookie ? getSetCookie.call(response.headers) : [];
  if (cookies.length === 0) {
    const single = response.headers.get("set-cookie");
    if (single) cookies.push(single);
  }
  return cookies
    .map((entry) => entry.split(";")[0]?.trim())
    .filter((pair): pair is string => Boolean(pair))
    .join("; ");
}

async function postAuth(
  auth: AuthInstance,
  path: string,
  body: Record<string, unknown>,
  cookie?: string,
): Promise<Response> {
  const headers = new Headers({
    "content-type": "application/json",
    origin: APP_BASE_URL,
  });
  if (cookie) {
    headers.set("cookie", cookie);
  }
  return auth.handler(
    new Request(`${APP_BASE_URL}${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    }),
  );
}

function extractQueryParams(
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

async function readJsonBody(req: IncomingMessage, optional = false): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (raw.length === 0) {
    if (optional) {
      return {};
    }
    throw new ApiServiceError("VALIDATION_ERROR", "Request body must be valid JSON.");
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new ApiServiceError("VALIDATION_ERROR", "Request body must be valid JSON.");
  }
}

function toWebHeaders(req: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (typeof value === "string") {
      headers.set(key, value);
    } else if (Array.isArray(value)) {
      for (const entry of value) {
        headers.append(key, entry);
      }
    }
  }
  return headers;
}

function parseUuidOrThrow(value: string, paramName: string): string {
  const parsed = uuidSchema.safeParse(value);
  if (!parsed.success) {
    throw new ApiServiceError("VALIDATION_ERROR", `Invalid ${paramName} identifier.`);
  }
  return parsed.data;
}

function writeJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": String(Buffer.byteLength(payload, "utf8")),
  });
  res.end(payload);
}

/**
 * In-process Node HTTP server exposing the exact `/api/v1/*` routes backed by
 * real `@rv/auth` (`requireActorFromHeaders`) + real `@rv/api` services + PostgreSQL 17.
 */
async function startLiveApiServer(
  db: TestDatabaseHandle["db"],
  auth: AuthInstance,
): Promise<{
  readonly server: Server;
  readonly baseUrl: string;
  close(): Promise<void>;
}> {
  const resourceService = new ResourceService(db);
  const collectionService = new CollectionService(db);
  const tagService = new TagService(db);
  const searchService = new SearchService(db);
  const importExportService = new ImportExportService(db);

  const server = createServer((req, res) => {
    void (async () => {
      const requestId = randomUUID();
      try {
        const method = (req.method ?? "GET").toUpperCase();
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        const pathname = url.pathname.replace(/\/+$/, "") || "/";

        const actor = await requireActorFromHeaders(toWebHeaders(req), { auth, db });

        // GET /api/v1/me
        if (method === "GET" && pathname === "/api/v1/me") {
          const profile = await getCurrentActorProfile(actor, db);
          writeJson(res, 200, ok(profile));
          return;
        }

        // Workspace routes: /api/v1/workspaces/:wsId/...
        const wsPrefix = "/api/v1/workspaces/";
        if (!pathname.startsWith(wsPrefix)) {
          writeJson(res, 404, fail("NOT_FOUND", "API route not found.", requestId));
          return;
        }

        const segments = pathname
          .slice(wsPrefix.length)
          .split("/")
          .map((part) => decodeURIComponent(part));
        const rawWsId = segments[0];
        if (!rawWsId) {
          writeJson(res, 404, fail("NOT_FOUND", "Workspace route not found.", requestId));
          return;
        }
        const wsId = parseUuidOrThrow(rawWsId, "wsId");
        const section = segments[1];
        const entityId = segments[2];
        const subAction = segments[3];

        // /resources
        if (section === "resources" && segments.length === 2) {
          if (method === "GET") {
            const rawQuery = extractQueryParams(url.searchParams, ["tagIds", "resourceTypes"]);
            const query = resourceListQuerySchema.parse(rawQuery);
            const result = await searchService.searchResources(actor, wsId, query);
            writeJson(
              res,
              200,
              ok(result.items, {
                nextCursor: result.nextCursor,
                totalCount: result.totalCount,
              }),
            );
            return;
          }
          if (method === "POST") {
            const body = await readJsonBody(req);
            const input = createResourceSchema.parse(body);
            const created = await resourceService.create(actor, wsId, input);
            writeJson(res, 201, ok(created));
            return;
          }
        }

        // /resources/:id
        if (section === "resources" && segments.length === 3 && entityId) {
          const resourceId = parseUuidOrThrow(entityId, "id");
          if (method === "GET") {
            const resource = await resourceService.getById(actor, wsId, resourceId);
            writeJson(res, 200, ok(resource));
            return;
          }
          if (method === "PATCH") {
            const body = await readJsonBody(req);
            const input = updateResourceSchema.parse(body);
            const updated = await resourceService.update(actor, wsId, resourceId, input);
            writeJson(res, 200, ok(updated));
            return;
          }
          if (method === "DELETE") {
            const deleted = await resourceService.deletePermanently(actor, wsId, resourceId);
            writeJson(res, 200, ok(deleted));
            return;
          }
        }

        // /resources/:id/{favorite,archive,trash,restore}
        if (section === "resources" && segments.length === 4 && entityId && subAction) {
          const resourceId = parseUuidOrThrow(entityId, "id");
          if (method === "POST" && subAction === "favorite") {
            const body = await readJsonBody(req, true);
            const input = toggleFavoriteSchema.parse(body);
            const updated = await resourceService.toggleFavorite(actor, wsId, resourceId, input);
            writeJson(res, 200, ok(updated));
            return;
          }
          if (method === "POST" && subAction === "archive") {
            const body = await readJsonBody(req, true);
            const input = toggleArchiveSchema.parse(body);
            const updated = await resourceService.toggleArchive(actor, wsId, resourceId, input);
            writeJson(res, 200, ok(updated));
            return;
          }
          if (method === "POST" && subAction === "trash") {
            const updated = await resourceService.moveToTrash(actor, wsId, resourceId);
            writeJson(res, 200, ok(updated));
            return;
          }
          if (method === "POST" && subAction === "restore") {
            const updated = await resourceService.restoreFromTrash(actor, wsId, resourceId);
            writeJson(res, 200, ok(updated));
            return;
          }
        }

        // /collections
        if (section === "collections" && segments.length === 2) {
          if (method === "GET") {
            const collections = await collectionService.list(actor, wsId);
            writeJson(res, 200, ok(collections));
            return;
          }
          if (method === "POST") {
            const body = await readJsonBody(req);
            const input = createCollectionSchema.parse(body);
            const created = await collectionService.create(actor, wsId, input);
            writeJson(res, 201, ok(created));
            return;
          }
        }

        // /collections/:id
        if (section === "collections" && segments.length === 3 && entityId) {
          const collectionId = parseUuidOrThrow(entityId, "id");
          if (method === "GET") {
            const collection = await collectionService.getById(actor, wsId, collectionId);
            writeJson(res, 200, ok(collection));
            return;
          }
          if (method === "PATCH") {
            const body = await readJsonBody(req);
            const input = updateCollectionSchema.parse(body);
            const updated = await collectionService.update(actor, wsId, collectionId, input);
            writeJson(res, 200, ok(updated));
            return;
          }
          if (method === "DELETE") {
            const deleted = await collectionService.delete(actor, wsId, collectionId);
            writeJson(res, 200, ok(deleted));
            return;
          }
        }

        // /tags
        if (section === "tags" && segments.length === 2) {
          if (method === "GET") {
            const tags = await tagService.list(actor, wsId);
            writeJson(res, 200, ok(tags));
            return;
          }
          if (method === "POST") {
            const body = await readJsonBody(req);
            const input = createTagSchema.parse(body);
            const created = await tagService.create(actor, wsId, input);
            writeJson(res, 201, ok(created));
            return;
          }
        }

        // /export (returns raw text/file content with headers, matching Next.js route)
        if (section === "export" && segments.length === 2 && method === "GET") {
          const rawQuery = extractQueryParams(url.searchParams, ["tagIds"]);
          const query = exportQuerySchema.parse(rawQuery);
          const exported = await importExportService.exportWorkspace(actor, wsId, {
            format: query.format,
            ...(query.view !== undefined ? { view: query.view } : {}),
            ...(query.collectionId !== undefined ? { collectionId: query.collectionId } : {}),
            ...(query.tagIds.length > 0 ? { tagIds: query.tagIds } : {}),
            ...(query.q !== undefined ? { q: query.q } : {}),
          });

          const responseHeaders: Record<string, string> = {
            "Content-Type": exported.contentType,
            "Content-Disposition": `attachment; filename="${exported.filename}"`,
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
            "X-Resource-Count": String(exported.resourceCount),
          };
          if (query.format === "html") {
            responseHeaders["Content-Security-Policy"] = "default-src 'none'; sandbox";
          }

          res.writeHead(200, responseHeaders);
          res.end(exported.content);
          return;
        }

        writeJson(res, 404, fail("NOT_FOUND", `Route ${method} ${pathname} not found.`, requestId));
      } catch (error) {
        if (error instanceof AuthError) {
          writeJson(res, error.statusCode, fail(error.code, error.message, requestId));
          return;
        }
        if (error instanceof ApiServiceError) {
          writeJson(
            res,
            error.statusCode,
            fail(error.code, error.message, requestId, error.details),
          );
          return;
        }
        if (error instanceof Error && error.name === "ZodError") {
          writeJson(res, 400, fail("VALIDATION_ERROR", error.message, requestId));
          return;
        }
        writeJson(
          res,
          500,
          fail(
            "INTERNAL_ERROR",
            error instanceof Error ? error.message : "Unexpected API test server error.",
            requestId,
          ),
        );
      }
    })();
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    server,
    baseUrl,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
        if (typeof server.closeIdleConnections === "function") {
          server.closeIdleConnections();
        }
      }),
  };
}

/**
 * Bidirectional JSON-RPC stdio client transport wired to paired in-memory Node streams,
 * allowing official MCP `Client` instances to talk directly to `startStdioMcpServer`'s
 * `StdioServerTransport` while recording every raw stdout chunk for protocol purity checks.
 */
class PairedStdioClientTransport implements Transport {
  private readonly readBuffer = new ReadBuffer();
  private started = false;
  readonly rawStdoutChunks: string[] = [];

  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;

  constructor(
    private readonly clientToServer: PassThrough,
    private readonly serverToClient: PassThrough,
  ) {}

  private readonly handleData = (chunk: Buffer): void => {
    this.rawStdoutChunks.push(chunk.toString("utf8"));
    this.readBuffer.append(chunk);
    while (true) {
      let msg: JSONRPCMessage | null;
      try {
        msg = this.readBuffer.readMessage();
      } catch (error) {
        this.onerror?.(error instanceof Error ? error : new Error(String(error)));
        break;
      }
      if (msg === null) {
        break;
      }
      this.onmessage?.(msg);
    }
  };

  async start(): Promise<void> {
    if (this.started) {
      return;
    }
    this.started = true;
    this.serverToClient.on("data", this.handleData);
  }

  async send(message: JSONRPCMessage): Promise<void> {
    const serialized = serializeMessage(message);
    this.clientToServer.write(serialized);
  }

  async close(): Promise<void> {
    this.serverToClient.off("data", this.handleData);
    this.readBuffer.clear();
    this.clientToServer.end();
    this.onclose?.();
  }
}

function parseToolJson<T>(result: CallToolResult): T {
  const textContent = result.content.find((block) => block.type === "text");
  if (!textContent || textContent.type !== "text") {
    throw new Error(`Expected text content in MCP tool result, got: ${JSON.stringify(result)}`);
  }
  return JSON.parse(textContent.text) as T;
}

async function connectHttpMcpClient(
  mcpUrl: string,
  token: string,
  extraHeaders: Record<string, string> = {},
): Promise<{ readonly client: Client; close(): Promise<void> }> {
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${token}`,
        ...extraHeaders,
      },
    },
  });
  const client = new Client({
    name: "resourcevault-integration-http-client",
    version: "1.0.0",
  });
  await client.connect(transport);
  return {
    client,
    close: async () => {
      await client.close();
    },
  };
}

describe("ResourceVault MCP Server — Live HTTP + Stdio + PostgreSQL 17 Integration", () => {
  let dbHandle: TestDatabaseHandle;
  let auth: AuthInstance;
  let workspaceService: WorkspaceService;
  let tokenService: ApiTokenService;
  let resourceService: ResourceService;
  let liveApi: Awaited<ReturnType<typeof startLiveApiServer>>;
  let mcpHttp: McpHttpServerHandle;
  let mcpUrl: string;
  let mcpHealthUrl: string;

  let userA: TestUser;
  let userB: TestUser;
  let teamMember: TestUser;

  async function registerUser(name: string, email: string): Promise<TestUser> {
    const signUp = await postAuth(auth, "/api/auth/sign-up/email", {
      name,
      email,
      password: "McpIntegrationPassword123!",
    });
    expect(signUp.status).toBe(200);

    const signIn = await postAuth(auth, "/api/auth/sign-in/email", {
      email,
      password: "McpIntegrationPassword123!",
    });
    expect(signIn.status).toBe(200);
    const cookie = extractCookieHeader(signIn);
    const actor = await requireActorFromHeaders(new Headers({ cookie }), {
      auth,
      db: dbHandle.db,
    });
    const workspaces = await workspaceService.listForActor(actor);
    const personal = workspaces.find((w) => w.type === "personal");
    expect(personal).toBeDefined();
    return {
      actor,
      personalWorkspaceId: personal!.id,
    };
  }

  beforeAll(async () => {
    dbHandle = await createTestDatabase({ seed: true });
    const env = parseServerEnv({
      NODE_ENV: "test",
      APP_URL: APP_BASE_URL,
      AUTH_SECRET: "mcp-integration-test-secret-with-at-least-32-chars",
      AUTH_REQUIRE_EMAIL_VERIFICATION: "false",
      EMAIL_PROVIDER: "console",
    });
    auth = createAuth({
      db: dbHandle.db,
      env,
      emailProvider: new ConsoleEmailProvider({ silent: true }),
      enableNextCookies: false,
    });

    workspaceService = new WorkspaceService(dbHandle.db);
    tokenService = new ApiTokenService(dbHandle.db);
    resourceService = new ResourceService(dbHandle.db);

    userA = await registerUser("MCP Owner A", "mcp-owner-a@example.com");
    userB = await registerUser("MCP Owner B", "mcp-owner-b@example.com");
    teamMember = await registerUser("MCP Team Editor", "mcp-team-editor@example.com");

    liveApi = await startLiveApiServer(dbHandle.db, auth);
    mcpHttp = createMcpHttpServer({
      apiBaseUrl: liveApi.baseUrl,
      host: "127.0.0.1",
      port: 0,
      silent: true,
    });
    const bound = await mcpHttp.listen();
    mcpUrl = bound.mcpUrl;
    mcpHealthUrl = bound.healthUrl;
  });

  afterAll(async () => {
    await mcpHttp.close();
    await liveApi.close();
    await dbHandle.close();
  });

  it("1. enforces unauthenticated 401 rejection, Origin 403 DNS-rebinding defense, 405/413 guards, public /health, and revoked token 401", async () => {
    // Public /health exposes only liveness metadata and zero private data
    const healthRes = await fetch(mcpHealthUrl);
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as Record<string, unknown>;
    expect(healthJson).toEqual({
      status: "ok",
      service: MCP_SERVER_NAME,
      transport: "streamable-http",
    });

    const sampleInitBody = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "probe", version: "1.0.0" },
      },
    });

    // Missing Authorization header -> 401 BEFORE touching MCP transport
    const noAuthRes = await fetch(mcpUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: sampleInitBody,
    });
    expect(noAuthRes.status).toBe(401);
    const noAuthJson = (await noAuthRes.json()) as { error: { code: string; message: string } };
    expect(noAuthJson.error.code).toBe("UNAUTHORIZED");

    // Non-rv_ prefix token -> 401
    const wrongPrefixRes = await fetch(mcpUrl, {
      method: "POST",
      headers: {
        Authorization: "Bearer not_a_valid_prefix_token_123456",
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: sampleInitBody,
    });
    expect(wrongPrefixRes.status).toBe(401);

    // Too-short rv_ token (< 16 chars) -> 401
    const shortTokenRes = await fetch(mcpUrl, {
      method: "POST",
      headers: {
        Authorization: "Bearer rv_short123",
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: sampleInitBody,
    });
    expect(shortTokenRes.status).toBe(401);

    // Mint a real token, then test Origin rejection, 405, 413, and revocation
    const tempPat = await tokenService.createToken(userA.actor, {
      workspaceId: userA.personalWorkspaceId,
      name: "Temporary Probe PAT",
      scopes: ["resources:read"],
      channelHint: "mcp",
    });

    // Disallowed Origin headers -> 403 Forbidden (even with valid Bearer token!)
    for (const disallowedOrigin of [
      "https://evil-rebinding.example",
      "http://localhost.evil.example:3000",
      "http://localhost:3000?",
      "http://localhost:3000#",
      "null",
    ]) {
      const badOriginRes = await fetch(mcpUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${tempPat.token}`,
          Origin: disallowedOrigin,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: sampleInitBody,
      });
      expect(badOriginRes.status, `Origin "${disallowedOrigin}" must be rejected`).toBe(403);
      const badOriginJson = (await badOriginRes.json()) as { error: { code: string } };
      expect(badOriginJson.error.code).toBe("FORBIDDEN_ORIGIN");
    }

    // Allowed loopback Origin -> succeeds
    const loopbackConn = await connectHttpMcpClient(mcpUrl, tempPat.token, {
      Origin: "http://localhost:3000",
    });
    try {
      const searchRes = (await loopbackConn.client.callTool({
        name: "search_resources",
        arguments: {},
      })) as CallToolResult;
      expect(searchRes.isError).not.toBe(true);
    } finally {
      await loopbackConn.close();
    }

    // Unsupported methods on /mcp in stateless mode -> 405 Method Not Allowed with Allow: POST
    for (const unsupportedMethod of ["GET", "DELETE"] as const) {
      const methodRes = await fetch(mcpUrl, {
        method: unsupportedMethod,
        headers: {
          Authorization: `Bearer ${tempPat.token}`,
          Accept: "text/event-stream",
        },
      });
      expect(methodRes.status).toBe(405);
      expect(methodRes.headers.get("allow")).toBe("POST");
    }

    // Invalid JSON body -> 400 JSON-RPC parse error (-32700)
    const badJsonRes = await fetch(mcpUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tempPat.token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: "{not-valid-json",
    });
    expect(badJsonRes.status).toBe(400);
    const badJsonPayload = (await badJsonRes.json()) as { error: { code: number } };
    expect(badJsonPayload.error.code).toBe(-32700);

    // Oversized body (> 1 MiB, declared Content-Length) -> 413 Payload Too Large + Connection: close
    const oversizedBody = JSON.stringify({
      jsonrpc: "2.0",
      id: 99,
      method: "tools/list",
      params: { padding: "x".repeat(1_048_600) },
    });
    const oversizedRes = await fetch(mcpUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tempPat.token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: oversizedBody,
    });
    expect(oversizedRes.status).toBe(413);
    expect(oversizedRes.headers.get("connection")?.toLowerCase()).toBe("close");
    const oversizedPayload = (await oversizedRes.json()) as { error: { code: string } };
    expect(oversizedPayload.error.code).toBe("PAYLOAD_TOO_LARGE");

    const sampleToolsListBody = JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
      params: {},
    });
    const sampleUnconfirmedTrashBody = JSON.stringify({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "trash_resource",
        arguments: { resourceId: randomUUID() },
      },
    });

    // Forged/nonexistent rv_live_... token MUST receive immediate HTTP 401 + WWW-Authenticate
    // BEFORE touching MCP handlers (initialize, tools/list, and unconfirmed destructive tools/call)
    const forgedToken = "rv_live_nonexistent_token_0123456789abcdef";
    for (const body of [sampleInitBody, sampleToolsListBody, sampleUnconfirmedTrashBody]) {
      const forgedRes = await fetch(mcpUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${forgedToken}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body,
      });
      expect(forgedRes.status).toBe(401);
      expect(forgedRes.headers.get("www-authenticate")).toBe('Bearer realm="resourcevault-mcp"');
      const errJson = (await forgedRes.json()) as { error: { code: string; message: string } };
      expect(errJson.error.code).toBe("UNAUTHORIZED");
      expect(JSON.stringify(errJson)).not.toContain(forgedToken);
      expect(JSON.stringify(errJson)).not.toContain("MCP Owner A");
    }

    // Official StreamableHTTPClientTransport connect() MUST reject on forged PAT (401)
    await expect(connectHttpMcpClient(mcpUrl, forgedToken)).rejects.toMatchObject({ code: 401 });

    // Programmatic mixed-case allowedOrigins, trailing ?/# rejection, and chunked oversized POST (413 + Connection: close)
    const customMcp = createMcpHttpServer({
      apiBaseUrl: liveApi.baseUrl,
      host: "127.0.0.1",
      port: 0,
      allowedOrigins: ["HTTPS://Vault.Example.com"],
      maxRequestBodyBytes: 4_096,
      silent: true,
    });
    const customBound = await customMcp.listen();
    const keepAliveAgent = new HttpAgent({ keepAlive: true, maxSockets: 1 });
    try {
      // Normalized mixed-case programmatic origin accepts lowercase https://vault.example.com
      const allowedCustomRes = await fetch(customBound.mcpUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${tempPat.token}`,
          Origin: "https://vault.example.com",
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: sampleInitBody,
      });
      expect(allowedCustomRes.status).toBe(200);

      // Trailing ? or # on otherwise-allowed origin MUST be rejected (403)
      for (const badCustomOrigin of ["https://vault.example.com?", "https://vault.example.com#"]) {
        const res = await fetch(customBound.mcpUrl, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${tempPat.token}`,
            Origin: badCustomOrigin,
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
          },
          body: sampleInitBody,
        });
        expect(res.status).toBe(403);
      }

      // Chunked POST without Content-Length exceeding 4 KiB cap -> 413 + Connection: close
      const chunkedResult = await new Promise<{
        statusCode: number;
        connectionHeader: string | undefined;
        body: string;
      }>((resolve, reject) => {
        const req = httpRequest(
          {
            hostname: "127.0.0.1",
            port: customBound.port,
            path: "/mcp",
            method: "POST",
            agent: keepAliveAgent,
            headers: {
              Authorization: `Bearer ${tempPat.token}`,
              "Content-Type": "application/json",
              Accept: "application/json, text/event-stream",
              "Transfer-Encoding": "chunked",
            },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (chunk: Buffer) => chunks.push(chunk));
            res.on("end", () => {
              resolve({
                statusCode: res.statusCode ?? 0,
                connectionHeader: res.headers.connection,
                body: Buffer.concat(chunks).toString("utf8"),
              });
            });
          },
        );
        req.on("error", (err) => {
          // On chunked early-close, client socket write after server 413+close may emit ECONNRESET/EPIPE
          // only if not already resolved by response.
          reject(err);
        });
        req.write('{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{"pad":"');
        req.write("a".repeat(8_192));
        req.end('"}}');
      });

      expect(chunkedResult.statusCode).toBe(413);
      expect(chunkedResult.connectionHeader?.toLowerCase()).toBe("close");
      expect((JSON.parse(chunkedResult.body) as { error: { code: string } }).error.code).toBe(
        "PAYLOAD_TOO_LARGE",
      );

      // Next request on the same keepAliveAgent MUST succeed cleanly (zero poisoned socket / ECONNRESET)
      const followUpStatus = await new Promise<number>((resolve, reject) => {
        const req = httpRequest(
          {
            hostname: "127.0.0.1",
            port: customBound.port,
            path: "/mcp",
            method: "POST",
            agent: keepAliveAgent,
            headers: {
              Authorization: `Bearer ${tempPat.token}`,
              "Content-Type": "application/json",
              Accept: "application/json, text/event-stream",
              "Content-Length": String(Buffer.byteLength(sampleInitBody, "utf8")),
            },
          },
          (res) => {
            res.resume();
            res.on("end", () => resolve(res.statusCode ?? 0));
          },
        );
        req.on("error", reject);
        req.end(sampleInitBody);
      });
      expect(followUpStatus).toBe(200);
    } finally {
      keepAliveAgent.destroy();
      await customMcp.close();
    }

    // Secret redaction handles trailing '-' and '_rv_...' prefixes cleanly
    expect(redactSecrets("token=rv_live_abc123- and prefix_rv_live_xyz789-")).toBe(
      "token=rv_[REDACTED] and prefix_rv_[REDACTED]",
    );

    // Revoke tempPat -> immediate HTTP 401 rejection on initialize AND tools/list BEFORE touching MCP handlers
    await tokenService.revokeToken(userA.actor, userA.personalWorkspaceId, tempPat.record.id);
    for (const body of [sampleInitBody, sampleToolsListBody]) {
      const revokedRes = await fetch(mcpUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${tempPat.token}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body,
      });
      expect(revokedRes.status).toBe(401);
      expect(revokedRes.headers.get("www-authenticate")).toBe('Bearer realm="resourcevault-mcp"');
      const revokedJson = (await revokedRes.json()) as { error: { code: string } };
      expect(revokedJson.error.code).toBe("UNAUTHORIZED");
    }
    await expect(connectHttpMcpClient(mcpUrl, tempPat.token)).rejects.toMatchObject({ code: 401 });

    // Verify upstream 429 / 503 / 502 error status mapping on preflight auth
    for (const [upstreamStatus, expectedHttpStatus] of [
      [429, 429],
      [500, 503],
    ] as const) {
      const mockErrorMcp = createMcpHttpServer({
        apiBaseUrl: "http://127.0.0.1:3000",
        host: "127.0.0.1",
        port: 0,
        silent: true,
        fetch: async () =>
          new Response(
            JSON.stringify({
              error: { code: "UPSTREAM_ERR", message: "Upstream error", requestId: "req-1" },
            }),
            { status: upstreamStatus, headers: { "Content-Type": "application/json" } },
          ),
      });
      const mockBound = await mockErrorMcp.listen();
      try {
        const res = await fetch(mockBound.mcpUrl, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${forgedToken}`,
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
          },
          body: sampleInitBody,
        });
        expect(res.status).toBe(expectedHttpStatus);
      } finally {
        await mockErrorMcp.close();
      }
    }
  });

  it("2. enforces Read-Only PAT scopes: allows all 5 read/export tools and denies all 9 write/delete tools with 403", async () => {
    // Seed a resource, collection, and tag in User A's workspace so reads return real rows
    const seededCollection = await new CollectionService(dbHandle.db).create(
      userA.actor,
      userA.personalWorkspaceId,
      { name: "ReadOnly Seed Collection" },
    );
    const seededTag = await new TagService(dbHandle.db).create(
      userA.actor,
      userA.personalWorkspaceId,
      { name: "readonly-seed" },
    );
    const seededResource = await resourceService.create(userA.actor, userA.personalWorkspaceId, {
      title: "ReadOnly Seed Resource",
      resourceTypeSlug: "bookmark",
      url: "https://resourcevault.example/docs/readonly-seed",
      description: "Seeded entry for read-only PAT verification",
      collectionIds: [seededCollection.id],
      tagIds: [seededTag.id],
    });

    const readOnlyPat = await tokenService.createToken(userA.actor, {
      workspaceId: userA.personalWorkspaceId,
      name: "MCP Read-Only PAT",
      scopes: ["resources:read", "collections:read", "tags:read", "export:read"],
      channelHint: "mcp",
    });

    const conn = await connectHttpMcpClient(mcpUrl, readOnlyPat.token);
    try {
      // 5 read tools MUST succeed
      const searchRes = (await conn.client.callTool({
        name: "search_resources",
        arguments: { q: "ReadOnly Seed" },
      })) as CallToolResult;
      expect(searchRes.isError).not.toBe(true);
      const searchData = parseToolJson<{ items: ResourceDto[] }>(searchRes);
      expect(searchData.items.some((r) => r.id === seededResource.id)).toBe(true);

      const getRes = (await conn.client.callTool({
        name: "get_resource",
        arguments: { resourceId: seededResource.id },
      })) as CallToolResult;
      expect(getRes.isError).not.toBe(true);
      expect(parseToolJson<{ resource: ResourceDto }>(getRes).resource.id).toBe(seededResource.id);

      const colsRes = (await conn.client.callTool({
        name: "list_collections",
        arguments: {},
      })) as CallToolResult;
      expect(colsRes.isError).not.toBe(true);
      expect(
        parseToolJson<{ collections: CollectionDto[] }>(colsRes).collections.some(
          (c) => c.id === seededCollection.id,
        ),
      ).toBe(true);

      const tagsRes = (await conn.client.callTool({
        name: "list_tags",
        arguments: {},
      })) as CallToolResult;
      expect(tagsRes.isError).not.toBe(true);
      expect(
        parseToolJson<{ tags: TagDto[] }>(tagsRes).tags.some((t) => t.id === seededTag.id),
      ).toBe(true);

      const exportRes = (await conn.client.callTool({
        name: "export_resources",
        arguments: { format: "json" },
      })) as CallToolResult;
      expect(exportRes.isError).not.toBe(true);
      const exportData = parseToolJson<{ content: string; format: string }>(exportRes);
      expect(exportData.format).toBe("json");
      expect(exportData.content).toContain("ReadOnly Seed Resource");

      // All 9 write/delete tools MUST be denied with 403
      const deniedInvocations: Array<{ name: string; arguments: Record<string, unknown> }> = [
        {
          name: "create_resource",
          arguments: { title: "Blocked Bookmark", url: "https://example.com/blocked" },
        },
        {
          name: "create_note",
          arguments: { title: "Blocked Note", content: "Should not be written" },
        },
        {
          name: "update_resource",
          arguments: {
            resourceId: seededResource.id,
            expectedVersion: seededResource.version,
            title: "Blocked Edit",
          },
        },
        {
          name: "tag_resource",
          arguments: {
            resourceId: seededResource.id,
            removeTagIds: [seededTag.id],
          },
        },
        {
          name: "manage_favorite",
          arguments: { resourceId: seededResource.id, isFavorite: true },
        },
        {
          name: "manage_collections",
          arguments: { action: "create", name: "Blocked Collection" },
        },
        {
          name: "archive_resource",
          arguments: { resourceId: seededResource.id, isArchived: true },
        },
        {
          name: "restore_resource",
          arguments: { resourceId: seededResource.id },
        },
        {
          name: "trash_resource",
          arguments: { resourceId: seededResource.id, confirm: true },
        },
      ];

      for (const invocation of deniedInvocations) {
        const res = (await conn.client.callTool(invocation)) as CallToolResult;
        expect(res.isError, `Expected ${invocation.name} to fail for read-only PAT`).toBe(true);
        const parsed = parseToolJson<ParsedToolError>(res);
        expect(parsed.error.statusCode, `Expected 403 for ${invocation.name}`).toBe(403);
      }

      // Also verify permanent delete is denied with 403
      const permDeleteRes = (await conn.client.callTool({
        name: "trash_resource",
        arguments: { resourceId: seededResource.id, permanent: true, confirm: true },
      })) as CallToolResult;
      expect(permDeleteRes.isError).toBe(true);
      expect(parseToolJson<ParsedToolError>(permDeleteRes).error.statusCode).toBe(403);
    } finally {
      await conn.close();
    }
  });

  it("3. exercises all 14 MCP tools end-to-end across Streamable HTTP and stdio, including 409 conflict, confirmation guards, and PostgreSQL audit_logs", async () => {
    const fullPat = await tokenService.createToken(userA.actor, {
      workspaceId: userA.personalWorkspaceId,
      name: "MCP Full Read+Write+Delete PAT",
      scopes: [
        "resources:read",
        "resources:write",
        "resources:delete",
        "collections:read",
        "collections:write",
        "tags:read",
        "tags:write",
        "export:read",
      ],
      channelHint: "mcp",
    });

    const httpConn = await connectHttpMcpClient(mcpUrl, fullPat.token);
    try {
      // Verify all 14 tools and annotations are registered
      const listed = await httpConn.client.listTools();
      const toolNames = listed.tools.map((tool) => tool.name);
      expect(toolNames).toHaveLength(MCP_TOOL_NAMES.length);
      for (const expectedName of MCP_TOOL_NAMES) {
        expect(toolNames).toContain(expectedName);
      }
      const trashTool = listed.tools.find((t) => t.name === "trash_resource");
      expect(trashTool?.annotations?.destructiveHint).toBe(true);
      const searchTool = listed.tools.find((t) => t.name === "search_resources");
      expect(searchTool?.annotations?.readOnlyHint).toBe(true);

      // (1) create_resource
      const createdResResult = (await httpConn.client.callTool({
        name: "create_resource",
        arguments: {
          title: "PostgreSQL 17 Full-Text Search Guide",
          resourceTypeSlug: "documentation",
          url: "https://www.postgresql.org/docs/17/textsearch.html",
          description: "Official PostgreSQL 17 FTS reference",
          notes: "Covers weighted tsvector and websearch_to_tsquery.",
        },
      })) as CallToolResult;
      expect(createdResResult.isError).not.toBe(true);
      const createdResource = parseToolJson<{ resource: ResourceDto }>(createdResResult).resource;
      expect(createdResource.version).toBe(1);
      expect(createdResource.domain).toBe("postgresql.org");

      // (2) create_note
      const createdNoteResult = (await httpConn.client.callTool({
        name: "create_note",
        arguments: {
          title: "MCP Architecture Notes",
          content: "# MCP Security\n- HTTP only via `/api/v1/*`\n- Scoped PATs",
          description: "Internal note created via MCP",
        },
      })) as CallToolResult;
      expect(createdNoteResult.isError).not.toBe(true);
      const createdNote = parseToolJson<{ resource: ResourceDto }>(createdNoteResult).resource;
      expect(createdNote.resourceType.slug).toBe("note");
      expect(createdNote.content).toContain("HTTP only");

      // (3) search_resources
      const searchResult = (await httpConn.client.callTool({
        name: "search_resources",
        arguments: { q: "websearch_to_tsquery" },
      })) as CallToolResult;
      expect(searchResult.isError).not.toBe(true);
      const searchPayload = parseToolJson<{ items: ResourceDto[]; totalCount: number }>(
        searchResult,
      );
      expect(searchPayload.items.some((item) => item.id === createdResource.id)).toBe(true);

      // (4) get_resource
      const getResult = (await httpConn.client.callTool({
        name: "get_resource",
        arguments: { resourceId: createdResource.id },
      })) as CallToolResult;
      expect(getResult.isError).not.toBe(true);
      expect(parseToolJson<{ resource: ResourceDto }>(getResult).resource.title).toBe(
        "PostgreSQL 17 Full-Text Search Guide",
      );

      // (5) update_resource + 409 VERSION_CONFLICT on stale expectedVersion
      const updateResult = (await httpConn.client.callTool({
        name: "update_resource",
        arguments: {
          resourceId: createdResource.id,
          expectedVersion: 1,
          title: "PostgreSQL 17 FTS Reference (Updated)",
        },
      })) as CallToolResult;
      expect(updateResult.isError).not.toBe(true);
      const updatedResource = parseToolJson<{ resource: ResourceDto }>(updateResult).resource;
      expect(updatedResource.version).toBe(2);
      expect(updatedResource.title).toBe("PostgreSQL 17 FTS Reference (Updated)");

      const conflictResult = (await httpConn.client.callTool({
        name: "update_resource",
        arguments: {
          resourceId: createdResource.id,
          expectedVersion: 1, // stale!
          title: "Stale Overwrite Attempt",
        },
      })) as CallToolResult;
      expect(conflictResult.isError).toBe(true);
      const conflictErr = parseToolJson<ParsedToolError>(conflictResult);
      expect(conflictErr.error.statusCode).toBe(409);
      expect(conflictErr.error.code).toBe("VERSION_CONFLICT");

      // Verify title was NOT overwritten
      const afterConflict = parseToolJson<{ resource: ResourceDto }>(
        (await httpConn.client.callTool({
          name: "get_resource",
          arguments: { resourceId: createdResource.id },
        })) as CallToolResult,
      ).resource;
      expect(afterConflict.title).toBe("PostgreSQL 17 FTS Reference (Updated)");

      // (6) tag_resource (add + remove) & (7) list_tags
      const tagAddResult = (await httpConn.client.callTool({
        name: "tag_resource",
        arguments: {
          resourceId: createdResource.id,
          addTagNames: ["PostgreSQL", "Search Engine"],
        },
      })) as CallToolResult;
      expect(tagAddResult.isError).not.toBe(true);
      const taggedResource = parseToolJson<{ resource: ResourceDto }>(tagAddResult).resource;
      expect(taggedResource.tags.map((t) => t.name)).toEqual(
        expect.arrayContaining(["PostgreSQL", "Search Engine"]),
      );

      const listTagsResult = (await httpConn.client.callTool({
        name: "list_tags",
        arguments: {},
      })) as CallToolResult;
      expect(listTagsResult.isError).not.toBe(true);
      const listedTags = parseToolJson<{ tags: TagDto[] }>(listTagsResult).tags;
      expect(listedTags.some((t) => t.name === "PostgreSQL")).toBe(true);

      const tagRemoveResult = (await httpConn.client.callTool({
        name: "tag_resource",
        arguments: {
          resourceId: createdResource.id,
          removeTagNames: ["Search Engine"],
        },
      })) as CallToolResult;
      expect(tagRemoveResult.isError).not.toBe(true);
      const untaggedResource = parseToolJson<{ resource: ResourceDto }>(tagRemoveResult).resource;
      expect(untaggedResource.tags.map((t) => t.name)).toEqual(["PostgreSQL"]);

      // (8) manage_favorite
      const favOnResult = (await httpConn.client.callTool({
        name: "manage_favorite",
        arguments: { resourceId: createdResource.id, isFavorite: true },
      })) as CallToolResult;
      expect(favOnResult.isError).not.toBe(true);
      expect(parseToolJson<{ resource: ResourceDto }>(favOnResult).resource.isFavorite).toBe(true);

      const favToggleOffResult = (await httpConn.client.callTool({
        name: "manage_favorite",
        arguments: { resourceId: createdResource.id },
      })) as CallToolResult;
      expect(favToggleOffResult.isError).not.toBe(true);
      expect(parseToolJson<{ resource: ResourceDto }>(favToggleOffResult).resource.isFavorite).toBe(
        false,
      );

      // (9) manage_collections (create, list_collections, assign, remove, unconfirmed delete refusal, confirmed delete)
      // & (10) list_collections
      const colCreateResult = (await httpConn.client.callTool({
        name: "manage_collections",
        arguments: { action: "create", name: "Database Engineering" },
      })) as CallToolResult;
      expect(colCreateResult.isError).not.toBe(true);
      const createdCol = parseToolJson<{ collection: CollectionDto }>(colCreateResult).collection;

      const listColsResult = (await httpConn.client.callTool({
        name: "list_collections",
        arguments: {},
      })) as CallToolResult;
      expect(listColsResult.isError).not.toBe(true);
      expect(
        parseToolJson<{ collections: CollectionDto[] }>(listColsResult).collections.some(
          (c) => c.id === createdCol.id,
        ),
      ).toBe(true);

      const assignColResult = (await httpConn.client.callTool({
        name: "manage_collections",
        arguments: {
          action: "add_resource",
          collectionId: createdCol.id,
          resourceId: createdResource.id,
        },
      })) as CallToolResult;
      expect(assignColResult.isError).not.toBe(true);
      expect(
        parseToolJson<{ resource: ResourceDto }>(assignColResult).resource.collections.map(
          (c) => c.id,
        ),
      ).toContain(createdCol.id);

      const updateColResult = (await httpConn.client.callTool({
        name: "manage_collections",
        arguments: {
          action: "update",
          collectionId: createdCol.id,
          name: "Database Engineering (Updated)",
        },
      })) as CallToolResult;
      expect(updateColResult.isError).not.toBe(true);
      expect(parseToolJson<{ collection: CollectionDto }>(updateColResult).collection.name).toBe(
        "Database Engineering (Updated)",
      );

      const removeColResult = (await httpConn.client.callTool({
        name: "manage_collections",
        arguments: {
          action: "remove_resource",
          collectionId: createdCol.id,
          resourceId: createdResource.id,
        },
      })) as CallToolResult;
      expect(removeColResult.isError).not.toBe(true);
      expect(
        parseToolJson<{ resource: ResourceDto }>(removeColResult).resource.collections.map(
          (c) => c.id,
        ),
      ).not.toContain(createdCol.id);

      const setColResult = (await httpConn.client.callTool({
        name: "manage_collections",
        arguments: {
          action: "set_resource_collections",
          resourceId: createdResource.id,
          collectionIds: [createdCol.id],
        },
      })) as CallToolResult;
      expect(setColResult.isError).not.toBe(true);
      expect(
        parseToolJson<{ resource: ResourceDto }>(setColResult).resource.collections.map(
          (c) => c.id,
        ),
      ).toEqual([createdCol.id]);

      // Unconfirmed collection delete MUST refuse without deleting
      const unconfirmedColDelete = (await httpConn.client.callTool({
        name: "manage_collections",
        arguments: { action: "delete", collectionId: createdCol.id },
      })) as CallToolResult;
      expect(unconfirmedColDelete.isError).toBe(true);
      expect(parseToolJson<ParsedToolError>(unconfirmedColDelete).error.code).toBe(
        "CONFIRMATION_REQUIRED",
      );

      // Confirmed collection delete MUST succeed
      const confirmedColDelete = (await httpConn.client.callTool({
        name: "manage_collections",
        arguments: { action: "delete", collectionId: createdCol.id, confirm: true },
      })) as CallToolResult;
      expect(confirmedColDelete.isError).not.toBe(true);
      expect(parseToolJson<{ deletedId: string }>(confirmedColDelete).deletedId).toBe(
        createdCol.id,
      );

      // (11) archive_resource & (12) restore_resource
      const archiveResult = (await httpConn.client.callTool({
        name: "archive_resource",
        arguments: { resourceId: createdResource.id, isArchived: true },
      })) as CallToolResult;
      expect(archiveResult.isError).not.toBe(true);
      expect(parseToolJson<{ resource: ResourceDto }>(archiveResult).resource.isArchived).toBe(
        true,
      );

      const unarchiveViaRestore = (await httpConn.client.callTool({
        name: "restore_resource",
        arguments: { resourceId: createdResource.id },
      })) as CallToolResult;
      expect(unarchiveViaRestore.isError).not.toBe(true);
      expect(
        parseToolJson<{ resource: ResourceDto }>(unarchiveViaRestore).resource.isArchived,
      ).toBe(false);

      // (13) trash_resource: unconfirmed refusal -> confirmed trash -> restore_resource -> confirmed permanent delete
      const unconfirmedTrash = (await httpConn.client.callTool({
        name: "trash_resource",
        arguments: { resourceId: createdNote.id },
      })) as CallToolResult;
      expect(unconfirmedTrash.isError).toBe(true);
      expect(parseToolJson<ParsedToolError>(unconfirmedTrash).error.code).toBe(
        "CONFIRMATION_REQUIRED",
      );

      const noteStillActive = parseToolJson<{ resource: ResourceDto }>(
        (await httpConn.client.callTool({
          name: "get_resource",
          arguments: { resourceId: createdNote.id },
        })) as CallToolResult,
      ).resource;
      expect(noteStillActive.isTrashed).toBe(false);

      const confirmedTrash = (await httpConn.client.callTool({
        name: "trash_resource",
        arguments: { resourceId: createdNote.id, confirm: true },
      })) as CallToolResult;
      expect(confirmedTrash.isError).not.toBe(true);
      expect(parseToolJson<{ resource: ResourceDto }>(confirmedTrash).resource.isTrashed).toBe(
        true,
      );

      const restoredFromTrash = (await httpConn.client.callTool({
        name: "restore_resource",
        arguments: { resourceId: createdNote.id },
      })) as CallToolResult;
      expect(restoredFromTrash.isError).not.toBe(true);
      expect(parseToolJson<{ resource: ResourceDto }>(restoredFromTrash).resource.isTrashed).toBe(
        false,
      );

      const permanentDelete = (await httpConn.client.callTool({
        name: "trash_resource",
        arguments: { resourceId: createdNote.id, permanent: true, confirm: true },
      })) as CallToolResult;
      expect(permanentDelete.isError).not.toBe(true);
      expect(
        parseToolJson<{ permanent: boolean; deletedId: string }>(permanentDelete),
      ).toMatchObject({
        permanent: true,
        deletedId: createdNote.id,
      });

      const getDeletedNote = (await httpConn.client.callTool({
        name: "get_resource",
        arguments: { resourceId: createdNote.id },
      })) as CallToolResult;
      expect(getDeletedNote.isError).toBe(true);
      expect(parseToolJson<ParsedToolError>(getDeletedNote).error.statusCode).toBe(404);

      // (14) export_resources across json, csv, html
      for (const fmt of ["json", "csv", "html"] as const) {
        const expRes = (await httpConn.client.callTool({
          name: "export_resources",
          arguments: { format: fmt },
        })) as CallToolResult;
        expect(expRes.isError).not.toBe(true);
        const expData = parseToolJson<{ format: string; content: string }>(expRes);
        expect(expData.format).toBe(fmt);
        expect(expData.content).toContain("PostgreSQL 17 FTS Reference (Updated)");
      }
    } finally {
      await httpConn.close();
    }

    // Also verify stdio transport (`startStdioMcpServer`) end-to-end against the same live API & PostgreSQL 17
    const clientToServer = new PassThrough();
    const serverToClient = new PassThrough();
    const stdioServer = await startStdioMcpServer({
      config: {
        apiBaseUrl: liveApi.baseUrl,
        apiToken: fullPat.token,
      },
      stdin: clientToServer,
      stdout: serverToClient,
      silent: true,
    });
    const stdioClientTransport = new PairedStdioClientTransport(clientToServer, serverToClient);
    const stdioClient = new Client({
      name: "resourcevault-integration-stdio-client",
      version: "1.0.0",
    });

    try {
      await stdioClient.connect(stdioClientTransport);
      const stdioTools = await stdioClient.listTools();
      expect(stdioTools.tools).toHaveLength(MCP_TOOL_NAMES.length);

      const stdioCreate = (await stdioClient.callTool({
        name: "create_resource",
        arguments: {
          title: "Stdio Transport Live Bookmark",
          resourceTypeSlug: "bookmark",
          url: "https://modelcontextprotocol.io/specification",
        },
      })) as CallToolResult;
      expect(stdioCreate.isError).not.toBe(true);
      const stdioResource = parseToolJson<{ resource: ResourceDto }>(stdioCreate).resource;
      expect(stdioResource.title).toBe("Stdio Transport Live Bookmark");

      const stdioSearch = (await stdioClient.callTool({
        name: "search_resources",
        arguments: { q: "Stdio Transport Live Bookmark" },
      })) as CallToolResult;
      expect(stdioSearch.isError).not.toBe(true);
      expect(
        parseToolJson<{ items: ResourceDto[] }>(stdioSearch).items.some(
          (item) => item.id === stdioResource.id,
        ),
      ).toBe(true);

      // Verify stdout contained strictly newline-delimited JSON-RPC frames (zero stray text)
      const stdoutLines = stdioClientTransport.rawStdoutChunks
        .join("")
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      expect(stdoutLines.length).toBeGreaterThanOrEqual(3);
      for (const line of stdoutLines) {
        const parsed = JSON.parse(line) as { jsonrpc?: string };
        expect(parsed.jsonrpc).toBe("2.0");
      }
    } finally {
      await stdioClient.close();
      await stdioServer.close();
    }

    // 5. Audit Logs verification in PostgreSQL 17: actor_type === "mcp" & api_token_id === fullPat.record.id
    const allTokenAuditRows = await dbHandle.db
      .select({
        action: schema.auditLogs.action,
        actorType: schema.auditLogs.actorType,
        apiTokenId: schema.auditLogs.apiTokenId,
        actorUserId: schema.auditLogs.actorUserId,
      })
      .from(schema.auditLogs)
      .where(
        and(
          eq(schema.auditLogs.workspaceId, userA.personalWorkspaceId),
          eq(schema.auditLogs.apiTokenId, fullPat.record.id),
        ),
      );

    // Token issuance itself was performed by the web session; every subsequent MCP write must be actorType === "mcp"
    const tokenCreateRow = allTokenAuditRows.find((row) => row.action === "token.create");
    expect(tokenCreateRow?.actorType).toBe("web");

    const mcpAuditRows = allTokenAuditRows.filter((row) => row.action !== "token.create");
    expect(mcpAuditRows.length).toBeGreaterThanOrEqual(11);
    for (const row of mcpAuditRows) {
      expect(row.actorType).toBe("mcp");
      expect(row.apiTokenId).toBe(fullPat.record.id);
      expect(row.actorUserId).toBe(userA.actor.userId);
    }

    const actions = new Set(mcpAuditRows.map((row) => row.action));
    expect(actions.has("resource.create")).toBe(true);
    expect(actions.has("resource.update")).toBe(true);
    expect(actions.has("resource.favorite")).toBe(true);
    expect(actions.has("resource.unfavorite")).toBe(true);
    expect(actions.has("resource.archive")).toBe(true);
    expect(actions.has("resource.trash")).toBe(true);
    expect(actions.has("resource.restore")).toBe(true);
    expect(actions.has("resource.delete_permanent")).toBe(true);
    expect(actions.has("collection.create")).toBe(true);
    expect(actions.has("collection.update")).toBe(true);
    expect(actions.has("collection.delete")).toBe(true);
    expect(actions.has("tag.create")).toBe(true);
  });

  it("4. enforces strict multi-user isolation on shared Streamable HTTP server and immediate runtime role downgrade", async () => {
    // Seed a private resource in User A's personal workspace
    const userAPrivate = await resourceService.create(userA.actor, userA.personalWorkspaceId, {
      title: "User A Top Secret Architecture Doc",
      resourceTypeSlug: "note",
      content: "Private content belonging exclusively to User A.",
    });

    // User B mints a full-scope PAT pinned to User B's personal workspace
    const userBPat = await tokenService.createToken(userB.actor, {
      workspaceId: userB.personalWorkspaceId,
      name: "User B MCP PAT",
      scopes: [
        "resources:read",
        "resources:write",
        "resources:delete",
        "collections:read",
        "collections:write",
        "tags:read",
        "tags:write",
        "export:read",
      ],
      channelHint: "mcp",
    });

    const userBConn = await connectHttpMcpClient(mcpUrl, userBPat.token);
    try {
      // User B's default search returns ZERO of User A's resources
      const ownSearch = (await userBConn.client.callTool({
        name: "search_resources",
        arguments: { q: "Top Secret" },
      })) as CallToolResult;
      expect(ownSearch.isError).not.toBe(true);
      expect(parseToolJson<{ items: ResourceDto[] }>(ownSearch).items).toHaveLength(0);

      // User B attempting to specify User A's workspaceId MUST be denied (403)
      const crossWsSearch = (await userBConn.client.callTool({
        name: "search_resources",
        arguments: { workspaceId: userA.personalWorkspaceId },
      })) as CallToolResult;
      expect(crossWsSearch.isError).toBe(true);
      expect(parseToolJson<ParsedToolError>(crossWsSearch).error.statusCode).toBe(403);

      // User B attempting to read User A's resource by ID in User A's workspace -> 403
      const crossWsGet = (await userBConn.client.callTool({
        name: "get_resource",
        arguments: {
          workspaceId: userA.personalWorkspaceId,
          resourceId: userAPrivate.id,
        },
      })) as CallToolResult;
      expect(crossWsGet.isError).toBe(true);
      expect(parseToolJson<ParsedToolError>(crossWsGet).error.statusCode).toBe(403);

      // User B attempting to read User A's resource ID inside User B's own workspace -> 404 (anti-enumeration)
      const crossIdGet = (await userBConn.client.callTool({
        name: "get_resource",
        arguments: { resourceId: userAPrivate.id },
      })) as CallToolResult;
      expect(crossIdGet.isError).toBe(true);
      expect(parseToolJson<ParsedToolError>(crossIdGet).error.statusCode).toBe(404);

      // User B attempting to mutate or delete User A's resource -> 403/404
      const crossMutate = (await userBConn.client.callTool({
        name: "update_resource",
        arguments: {
          workspaceId: userA.personalWorkspaceId,
          resourceId: userAPrivate.id,
          expectedVersion: userAPrivate.version,
          title: "Tampered by User B",
        },
      })) as CallToolResult;
      expect(crossMutate.isError).toBe(true);
      expect([403, 404]).toContain(parseToolJson<ParsedToolError>(crossMutate).error.statusCode);

      const crossDelete = (await userBConn.client.callTool({
        name: "trash_resource",
        arguments: {
          workspaceId: userA.personalWorkspaceId,
          resourceId: userAPrivate.id,
          permanent: true,
          confirm: true,
        },
      })) as CallToolResult;
      expect(crossDelete.isError).toBe(true);
      expect([403, 404]).toContain(parseToolJson<ParsedToolError>(crossDelete).error.statusCode);
    } finally {
      await userBConn.close();
    }

    // Confirm User A's private resource is completely untouched
    const stillIntact = await resourceService.getById(
      userA.actor,
      userA.personalWorkspaceId,
      userAPrivate.id,
    );
    expect(stillIntact.title).toBe("User A Top Secret Architecture Doc");

    // Team workspace runtime role downgrade test: editor -> viewer immediately caps existing write PAT!
    const [teamWs] = await dbHandle.db
      .insert(schema.workspaces)
      .values({
        name: "MCP Security Team",
        slug: "mcp-security-team",
        type: "team",
        ownerId: userA.actor.userId,
      })
      .returning();
    expect(teamWs).toBeDefined();

    await dbHandle.db.insert(schema.workspaceMembers).values([
      { workspaceId: teamWs!.id, userId: userA.actor.userId, role: "owner" },
      { workspaceId: teamWs!.id, userId: teamMember.actor.userId, role: "editor" },
    ]);

    const editorPat = await tokenService.createToken(teamMember.actor, {
      workspaceId: teamWs!.id,
      name: "Team Editor Write PAT",
      scopes: ["resources:read", "resources:write"],
      channelHint: "mcp",
    });

    const editorConn = await connectHttpMcpClient(mcpUrl, editorPat.token);
    try {
      // Before downgrade: editor CAN create resources
      const beforeDowngrade = (await editorConn.client.callTool({
        name: "create_resource",
        arguments: {
          title: "Editor Pre-Downgrade Resource",
          url: "https://example.com/before-downgrade",
        },
      })) as CallToolResult;
      expect(beforeDowngrade.isError).not.toBe(true);
      const createdByEditor = parseToolJson<{ resource: ResourceDto }>(beforeDowngrade).resource;

      // Downgrade editor -> viewer directly in PostgreSQL
      await dbHandle.db
        .update(schema.workspaceMembers)
        .set({ role: "viewer" })
        .where(
          and(
            eq(schema.workspaceMembers.workspaceId, teamWs!.id),
            eq(schema.workspaceMembers.userId, teamMember.actor.userId),
          ),
        );

      // Immediately after downgrade: the EXACT SAME PAT is blocked from writes (403)
      const blockedCreate = (await editorConn.client.callTool({
        name: "create_resource",
        arguments: {
          title: "Blocked Post-Downgrade Resource",
          url: "https://example.com/after-downgrade",
        },
      })) as CallToolResult;
      expect(blockedCreate.isError).toBe(true);
      expect(parseToolJson<ParsedToolError>(blockedCreate).error.statusCode).toBe(403);

      const blockedUpdate = (await editorConn.client.callTool({
        name: "update_resource",
        arguments: {
          resourceId: createdByEditor.id,
          expectedVersion: createdByEditor.version,
          title: "Blocked Post-Downgrade Edit",
        },
      })) as CallToolResult;
      expect(blockedUpdate.isError).toBe(true);
      expect(parseToolJson<ParsedToolError>(blockedUpdate).error.statusCode).toBe(403);

      // While read access STILL succeeds for the downgraded viewer
      const allowedRead = (await editorConn.client.callTool({
        name: "get_resource",
        arguments: { resourceId: createdByEditor.id },
      })) as CallToolResult;
      expect(allowedRead.isError).not.toBe(true);
      expect(parseToolJson<{ resource: ResourceDto }>(allowedRead).resource.id).toBe(
        createdByEditor.id,
      );
    } finally {
      await editorConn.close();
    }
  });
});
