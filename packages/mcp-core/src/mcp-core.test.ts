import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { CollectionDto, ResourceDto, TagDto } from "@rv/types";
import { describe, expect, it, vi } from "vitest";
import {
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  MCP_TOOL_NAMES,
  ResourceVaultApiError,
  ResourceVaultHttpClient,
  createResourceVaultMcpServer,
  resolveMcpClientConfigFromEnv,
  validateMcpClientConfig,
  type McpActorProfileDto,
} from "./index";

const TEST_API_BASE_URL = "http://127.0.0.1:3000";
const TEST_TOKEN = "rv_live_0123456789abcdef0123456789abcdef";
const TEST_WS_ID = "11111111-1111-4111-8111-111111111111";
const TEST_USER_ID = "22222222-2222-4222-8222-222222222222";
const TEST_RESOURCE_ID = "33333333-3333-4333-8333-333333333333";
const TEST_COLLECTION_ID = "44444444-4444-4444-8444-444444444444";
const TEST_COLLECTION_ID_2 = "44444444-4444-4444-8444-444444444445";
const TEST_TAG_ID_1 = "55555555-5555-4555-8555-555555555555";
const TEST_TAG_ID_2 = "55555555-5555-4555-8555-555555555556";
const TEST_TAG_ID_3 = "55555555-5555-4555-8555-555555555557";
const TEST_TYPE_ID = "66666666-6666-4666-8666-666666666666";

interface RecordedRequest {
  readonly method: string;
  readonly url: string;
  readonly pathAndQuery: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
  readonly hasSignal: boolean;
}

function makeResource(overrides: Partial<ResourceDto> = {}): ResourceDto {
  return {
    id: TEST_RESOURCE_ID,
    workspaceId: TEST_WS_ID,
    ownerId: TEST_USER_ID,
    updatedById: TEST_USER_ID,
    resourceTypeId: TEST_TYPE_ID,
    resourceType: {
      id: TEST_TYPE_ID,
      workspaceId: null,
      slug: "bookmark",
      label: "Bookmark",
      icon: "Bookmark",
      color: "blue",
      isSystem: true,
      schemaHint: {},
    },
    title: "ResourceVault Docs",
    url: "https://example.com/docs",
    normalizedUrl: "https://example.com/docs",
    domain: "example.com",
    description: "Official engineering documentation",
    content: "Detailed notes",
    faviconUrl: null,
    thumbnailAttachmentId: null,
    isFavorite: false,
    isArchived: false,
    archivedAt: null,
    isTrashed: false,
    trashedAt: null,
    version: 2,
    metadata: {},
    collections: [
      {
        id: TEST_COLLECTION_ID,
        name: "Engineering",
        slug: "engineering",
        icon: "Folder",
        color: "blue",
      },
    ],
    tags: [
      {
        id: TEST_TAG_ID_1,
        name: "TypeScript",
        slug: "typescript",
        color: "blue",
      },
    ],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
    ...overrides,
  };
}

function makeCollection(overrides: Partial<CollectionDto> = {}): CollectionDto {
  return {
    id: TEST_COLLECTION_ID,
    workspaceId: TEST_WS_ID,
    parentId: null,
    name: "Engineering",
    slug: "engineering",
    description: "Core engineering resources",
    icon: "Folder",
    color: "blue",
    sortOrder: 0,
    resourceCount: 3,
    version: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeTag(overrides: Partial<TagDto> = {}): TagDto {
  return {
    id: TEST_TAG_ID_1,
    workspaceId: TEST_WS_ID,
    name: "TypeScript",
    slug: "typescript",
    color: "blue",
    resourceCount: 5,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeMeProfile(overrides: Partial<McpActorProfileDto> = {}): McpActorProfileDto {
  return {
    userId: TEST_USER_ID,
    email: "owner@example.com",
    authMethod: "api_token",
    channel: "mcp",
    tokenWorkspaceId: TEST_WS_ID,
    workspaces: [
      {
        id: TEST_WS_ID,
        name: "Personal",
        slug: "personal",
        type: "personal",
        role: "owner",
      },
    ],
    ...overrides,
  };
}

function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...extraHeaders,
    },
  });
}

function parseToolJson(result: Awaited<ReturnType<Client["callTool"]>>): Record<string, unknown> {
  const content = result.content as Array<{ type: string; text?: string }>;
  expect(content.length).toBeGreaterThan(0);
  const first = content[0];
  expect(first?.type).toBe("text");
  return JSON.parse(first?.text ?? "{}") as Record<string, unknown>;
}

async function createConnectedHarness(options: {
  readonly handler: (req: RecordedRequest) => Response | Promise<Response>;
  readonly workspaceId?: string;
  readonly clientCapabilities?: Record<string, unknown>;
  readonly onElicit?: (params: unknown) => {
    readonly action: "accept" | "decline" | "cancel";
    readonly content?: Record<string, unknown>;
  };
}) {
  const requests: RecordedRequest[] = [];

  const mockFetch = vi.fn(
    async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const parsedUrl = new URL(url);
      const headers: Record<string, string> = {};
      if (init?.headers) {
        const h = new Headers(init.headers);
        h.forEach((value, key) => {
          headers[key.toLowerCase()] = value;
        });
      }
      let parsedBody: unknown = undefined;
      if (typeof init?.body === "string" && init.body.length > 0) {
        parsedBody = JSON.parse(init.body);
      }

      const recorded: RecordedRequest = {
        method: (init?.method ?? "GET").toUpperCase(),
        url,
        pathAndQuery: `${parsedUrl.pathname}${parsedUrl.search}`,
        headers,
        body: parsedBody,
        hasSignal: init?.signal !== undefined && init?.signal !== null,
      };
      requests.push(recorded);
      return options.handler(recorded);
    },
  ) as unknown as typeof globalThis.fetch;

  const created = createResourceVaultMcpServer({
    apiBaseUrl: TEST_API_BASE_URL,
    apiToken: TEST_TOKEN,
    ...(options.workspaceId !== undefined ? { workspaceId: options.workspaceId } : {}),
    fetch: mockFetch,
  });

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client(
    { name: "test-mcp-client", version: "1.0.0" },
    {
      capabilities: options.clientCapabilities ?? {},
    },
  );

  if (options.onElicit) {
    const onElicit = options.onElicit;
    client.setRequestHandler(ElicitRequestSchema, async (request) => {
      return onElicit(request.params);
    });
  }

  await Promise.all([created.server.connect(serverTransport), client.connect(clientTransport)]);

  return {
    client,
    created,
    requests,
    mockFetch,
    close: async () => {
      await Promise.all([client.close(), created.server.close()]);
    },
  };
}

describe("validateMcpClientConfig & resolveMcpClientConfigFromEnv", () => {
  it("normalizes valid configuration and clamps timeoutMs", () => {
    const lowTimeout = validateMcpClientConfig({
      apiBaseUrl: "https://vault.example.com///",
      apiToken: `  ${TEST_TOKEN}  `,
      workspaceId: TEST_WS_ID,
      timeoutMs: 250,
    });
    expect(lowTimeout).toEqual({
      apiBaseUrl: "https://vault.example.com",
      apiToken: TEST_TOKEN,
      workspaceId: TEST_WS_ID,
      timeoutMs: 1_000,
    });

    const highTimeout = validateMcpClientConfig({
      apiBaseUrl: "http://127.0.0.1:3000/",
      apiToken: TEST_TOKEN,
      timeoutMs: 120_000,
    });
    expect(highTimeout.timeoutMs).toBe(60_000);
    expect(highTimeout.workspaceId).toBeUndefined();

    const defaultTimeout = validateMcpClientConfig({
      apiBaseUrl: "http://127.0.0.1:3000",
      apiToken: TEST_TOKEN,
    });
    expect(defaultTimeout.timeoutMs).toBe(15_000);
  });

  it("rejects missing, non-rv_, short, or whitespace-containing tokens without echoing raw token", () => {
    const badTokens = ["", "   ", "sk_secret_1234567890", "rv_short", "rv_live_has space 12345"];
    for (const token of badTokens) {
      let caught: Error | null = null;
      try {
        validateMcpClientConfig({
          apiBaseUrl: TEST_API_BASE_URL,
          apiToken: token,
        });
      } catch (error) {
        caught = error as Error;
      }
      expect(caught).toBeInstanceOf(Error);
      if (token.trim().length > 0) {
        expect(caught?.message).not.toContain(token.trim());
      }
    }
  });

  it("rejects unsafe or invalid apiBaseUrl and invalid workspaceId", () => {
    expect(() =>
      validateMcpClientConfig({
        apiBaseUrl: "ftp://vault.example.com",
        apiToken: TEST_TOKEN,
      }),
    ).toThrow(/apiBaseUrl/i);

    expect(() =>
      validateMcpClientConfig({
        apiBaseUrl: "javascript:alert(1)",
        apiToken: TEST_TOKEN,
      }),
    ).toThrow(/apiBaseUrl/i);

    expect(() =>
      validateMcpClientConfig({
        apiBaseUrl: TEST_API_BASE_URL,
        apiToken: TEST_TOKEN,
        workspaceId: "not-a-uuid",
      }),
    ).toThrow(/workspaceId/i);

    expect(() =>
      validateMcpClientConfig({
        apiBaseUrl: TEST_API_BASE_URL,
        apiToken: TEST_TOKEN,
        timeoutMs: Number.NaN,
      }),
    ).toThrow(/timeoutMs/i);
  });

  it("resolves environment variables with safe defaults", () => {
    const resolved = resolveMcpClientConfigFromEnv({
      RV_API_TOKEN: TEST_TOKEN,
      RV_WORKSPACE_ID: "   ",
      RV_MCP_TIMEOUT_MS: "25000",
    });
    expect(resolved).toEqual({
      apiBaseUrl: "http://127.0.0.1:3000",
      apiToken: TEST_TOKEN,
      timeoutMs: 25_000,
    });

    expect(() => resolveMcpClientConfigFromEnv({})).toThrow(/RV_API_TOKEN/);
    expect(() =>
      resolveMcpClientConfigFromEnv({
        RV_API_TOKEN: TEST_TOKEN,
        RV_MCP_TIMEOUT_MS: "not-a-number",
      }),
    ).toThrow(/RV_MCP_TIMEOUT_MS/);
  });
});

describe("ResourceVaultHttpClient", () => {
  it("resolves and caches workspaceId from GET /api/v1/me when omitted from config", async () => {
    let meCalls = 0;
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/api/v1/me")) {
        meCalls += 1;
        return jsonResponse({ data: makeMeProfile({ tokenWorkspaceId: undefined }) });
      }
      return jsonResponse({ data: [] });
    }) as unknown as typeof globalThis.fetch;

    const client = new ResourceVaultHttpClient({
      apiBaseUrl: TEST_API_BASE_URL,
      apiToken: TEST_TOKEN,
      fetch: mockFetch,
    });

    const ws1 = await client.resolveWorkspaceId();
    const ws2 = await client.resolveWorkspaceId();
    expect(ws1).toBe(TEST_WS_ID);
    expect(ws2).toBe(TEST_WS_ID);
    expect(meCalls).toBe(1);
  });

  it("primes resolveWorkspaceId() from preflight getMe() without a second /api/v1/me fetch", async () => {
    let meCalls = 0;
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/api/v1/me")) {
        meCalls += 1;
        return jsonResponse({ data: makeMeProfile() });
      }
      return jsonResponse({ data: [] });
    }) as unknown as typeof globalThis.fetch;

    const client = new ResourceVaultHttpClient({
      apiBaseUrl: TEST_API_BASE_URL,
      apiToken: TEST_TOKEN,
      fetch: mockFetch,
    });

    const profile = await client.getMe();
    expect(profile.tokenWorkspaceId).toBe(TEST_WS_ID);
    const wsId = await client.resolveWorkspaceId();
    expect(wsId).toBe(TEST_WS_ID);
    expect(meCalls).toBe(1);

    // Explicit config workspaceId is never overwritten by getMe()
    const explicitWsId = "88888888-8888-4888-8888-888888888888";
    const explicitClient = new ResourceVaultHttpClient({
      apiBaseUrl: TEST_API_BASE_URL,
      apiToken: TEST_TOKEN,
      workspaceId: explicitWsId,
      fetch: mockFetch,
    });
    await explicitClient.getMe();
    expect(await explicitClient.resolveWorkspaceId()).toBe(explicitWsId);
  });

  it("throws clear ResourceVaultApiError when /api/v1/me has no workspaces", async () => {
    const mockFetch = vi.fn(async () =>
      jsonResponse({
        data: makeMeProfile({ tokenWorkspaceId: undefined, workspaces: [] }),
      }),
    ) as unknown as typeof globalThis.fetch;

    const client = new ResourceVaultHttpClient({
      apiBaseUrl: TEST_API_BASE_URL,
      apiToken: TEST_TOKEN,
      fetch: mockFetch,
    });

    await expect(client.resolveWorkspaceId()).rejects.toMatchObject({
      name: "ResourceVaultApiError",
      code: "WORKSPACE_NOT_FOUND",
    });
  });

  it("redacts exact tokens, trailing-hyphen tokens, and _rv_ patterns in upstream errors", async () => {
    const otherTokenTrailingHyphen = "rv_live_trailing_hyphen_999-";
    const prefixedToken = "prefix_rv_live_secret_token_1234";
    const mockFetch = vi.fn(async () =>
      jsonResponse(
        {
          error: {
            code: "UNAUTHORIZED",
            message: `Token ${TEST_TOKEN} and ${otherTokenTrailingHyphen} rejected (prefix 'rv_' required)`,
            details: {
              rawHeader: `Bearer ${TEST_TOKEN}`,
              other: prefixedToken,
            },
            requestId: "req-123",
          },
        },
        401,
      ),
    ) as unknown as typeof globalThis.fetch;

    const client = new ResourceVaultHttpClient({
      apiBaseUrl: TEST_API_BASE_URL,
      apiToken: TEST_TOKEN,
      fetch: mockFetch,
    });

    let caught: ResourceVaultApiError | null = null;
    try {
      await client.getMe();
    } catch (error) {
      caught = error as ResourceVaultApiError;
    }

    expect(caught).toBeInstanceOf(ResourceVaultApiError);
    expect(caught?.statusCode).toBe(401);
    expect(caught?.message).not.toContain(TEST_TOKEN);
    expect(caught?.message).not.toContain("rv_live_trailing_hyphen_999");
    expect(caught?.message).not.toContain("[REDACTED]-");
    expect(caught?.message).toContain("'rv_'");
    expect(caught?.message).toContain("[REDACTED]");
    expect(JSON.stringify(caught?.details)).not.toContain(TEST_TOKEN);
    expect(JSON.stringify(caught?.details)).not.toContain("rv_live_secret_token_1234");
    expect(JSON.stringify(caught?.details)).toContain("prefix_[REDACTED]");
  });
});

describe("ResourceVault MCP Server (official Client + InMemoryTransport)", () => {
  it("lists all 14 MCP tools with expected names, JSON schemas, and annotations", async () => {
    const harness = await createConnectedHarness({
      workspaceId: TEST_WS_ID,
      handler: () => jsonResponse({ data: [] }),
    });

    try {
      expect(MCP_SERVER_NAME).toBe("resourcevault-mcp");
      expect(MCP_SERVER_VERSION).toBe("0.1.0");
      expect(MCP_TOOL_NAMES).toHaveLength(14);

      const { tools } = await harness.client.listTools();
      const listedNames = tools.map((tool) => tool.name);
      expect(listedNames).toHaveLength(14);
      expect(new Set(listedNames)).toEqual(new Set(MCP_TOOL_NAMES));

      const byName = new Map(tools.map((tool) => [tool.name, tool]));
      for (const tool of tools) {
        expect(tool.description?.length).toBeGreaterThan(10);
        expect(tool.inputSchema.type).toBe("object");
        expect(tool.annotations?.openWorldHint).toBe(false);
      }

      for (const readOnlyTool of [
        "search_resources",
        "get_resource",
        "list_collections",
        "list_tags",
        "export_resources",
      ]) {
        expect(byName.get(readOnlyTool)?.annotations?.readOnlyHint).toBe(true);
        expect(byName.get(readOnlyTool)?.annotations?.destructiveHint).toBe(false);
      }

      expect(byName.get("trash_resource")?.annotations?.destructiveHint).toBe(true);
      expect(byName.get("trash_resource")?.annotations?.idempotentHint).toBe(false);
      expect(byName.get("manage_collections")?.annotations?.destructiveHint).toBe(true);
      expect(byName.get("update_resource")?.annotations?.idempotentHint).toBe(true);
      expect(byName.get("tag_resource")?.annotations?.idempotentHint).toBe(true);
      expect(byName.get("manage_favorite")?.annotations?.idempotentHint).toBe(true);
      expect(byName.get("archive_resource")?.annotations?.idempotentHint).toBe(true);
      expect(byName.get("restore_resource")?.annotations?.idempotentHint).toBe(true);
    } finally {
      await harness.close();
    }
  });

  it("executes all 14 tools with required Authorization, X-RV-Client, Accept, and User-Agent headers", async () => {
    const harness = await createConnectedHarness({
      handler: (req) => {
        // Assert security & protocol headers on EVERY request
        expect(req.headers["authorization"]).toBe(`Bearer ${TEST_TOKEN}`);
        expect(req.headers["x-rv-client"]).toBe("mcp");
        expect(req.headers["accept"]).toBe("application/json");
        expect(req.headers["user-agent"]).toBe(`${MCP_SERVER_NAME}/${MCP_SERVER_VERSION}`);
        expect(req.hasSignal).toBe(true);

        if (req.method === "GET" && req.pathAndQuery === "/api/v1/me") {
          return jsonResponse({ data: makeMeProfile() });
        }
        if (
          req.method === "GET" &&
          req.pathAndQuery.startsWith(`/api/v1/workspaces/${TEST_WS_ID}/resources?`)
        ) {
          return jsonResponse({
            data: [makeResource()],
            meta: { nextCursor: "cursor-next", totalCount: 1 },
          });
        }
        if (
          req.method === "GET" &&
          req.pathAndQuery === `/api/v1/workspaces/${TEST_WS_ID}/resources/${TEST_RESOURCE_ID}`
        ) {
          return jsonResponse({ data: makeResource() });
        }
        if (
          req.method === "POST" &&
          req.pathAndQuery === `/api/v1/workspaces/${TEST_WS_ID}/resources`
        ) {
          const body = req.body as Record<string, unknown>;
          return jsonResponse(
            {
              data: makeResource({
                title: String(body.title),
                content: typeof body.notes === "string" ? body.notes : null,
                url: typeof body.url === "string" ? body.url : null,
              }),
            },
            201,
          );
        }
        if (
          req.method === "PATCH" &&
          req.pathAndQuery === `/api/v1/workspaces/${TEST_WS_ID}/resources/${TEST_RESOURCE_ID}`
        ) {
          const body = req.body as Record<string, unknown>;
          return jsonResponse({
            data: makeResource({
              title: typeof body.title === "string" ? body.title : "ResourceVault Docs",
              version: Number(body.expectedVersion) + 1,
            }),
          });
        }
        if (
          req.method === "POST" &&
          req.pathAndQuery ===
            `/api/v1/workspaces/${TEST_WS_ID}/resources/${TEST_RESOURCE_ID}/favorite`
        ) {
          const body = req.body as { isFavorite?: boolean };
          return jsonResponse({
            data: makeResource({ isFavorite: body.isFavorite ?? true, version: 3 }),
          });
        }
        if (
          req.method === "POST" &&
          req.pathAndQuery ===
            `/api/v1/workspaces/${TEST_WS_ID}/resources/${TEST_RESOURCE_ID}/archive`
        ) {
          const body = req.body as { isArchived?: boolean };
          return jsonResponse({
            data: makeResource({ isArchived: body.isArchived ?? true, version: 3 }),
          });
        }
        if (
          req.method === "POST" &&
          req.pathAndQuery ===
            `/api/v1/workspaces/${TEST_WS_ID}/resources/${TEST_RESOURCE_ID}/trash`
        ) {
          return jsonResponse({ data: makeResource({ isTrashed: true, version: 3 }) });
        }
        if (
          req.method === "POST" &&
          req.pathAndQuery ===
            `/api/v1/workspaces/${TEST_WS_ID}/resources/${TEST_RESOURCE_ID}/restore`
        ) {
          return jsonResponse({
            data: makeResource({ isTrashed: false, isArchived: false, version: 4 }),
          });
        }
        if (
          req.method === "DELETE" &&
          req.pathAndQuery === `/api/v1/workspaces/${TEST_WS_ID}/resources/${TEST_RESOURCE_ID}`
        ) {
          return jsonResponse({ data: { deletedId: TEST_RESOURCE_ID } });
        }
        if (
          req.method === "GET" &&
          req.pathAndQuery === `/api/v1/workspaces/${TEST_WS_ID}/collections`
        ) {
          return jsonResponse({ data: [makeCollection()] });
        }
        if (
          req.method === "POST" &&
          req.pathAndQuery === `/api/v1/workspaces/${TEST_WS_ID}/collections`
        ) {
          const body = req.body as { name: string };
          return jsonResponse(
            { data: makeCollection({ id: TEST_COLLECTION_ID_2, name: body.name }) },
            201,
          );
        }
        if (
          req.method === "PATCH" &&
          req.pathAndQuery === `/api/v1/workspaces/${TEST_WS_ID}/collections/${TEST_COLLECTION_ID}`
        ) {
          const body = req.body as { name?: string };
          return jsonResponse({
            data: makeCollection({ name: body.name ?? "Engineering", version: 2 }),
          });
        }
        if (
          req.method === "DELETE" &&
          req.pathAndQuery === `/api/v1/workspaces/${TEST_WS_ID}/collections/${TEST_COLLECTION_ID}`
        ) {
          return jsonResponse({ data: { deletedId: TEST_COLLECTION_ID } });
        }
        if (req.method === "GET" && req.pathAndQuery === `/api/v1/workspaces/${TEST_WS_ID}/tags`) {
          return jsonResponse({
            data: [
              makeTag({ id: TEST_TAG_ID_1, name: "TypeScript", slug: "typescript" }),
              makeTag({ id: TEST_TAG_ID_2, name: "Docs", slug: "docs" }),
            ],
          });
        }
        if (req.method === "POST" && req.pathAndQuery === `/api/v1/workspaces/${TEST_WS_ID}/tags`) {
          const body = req.body as { name: string };
          return jsonResponse(
            {
              data: makeTag({
                id: TEST_TAG_ID_3,
                name: body.name,
                slug: body.name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
              }),
            },
            201,
          );
        }
        if (
          req.method === "GET" &&
          req.pathAndQuery.startsWith(`/api/v1/workspaces/${TEST_WS_ID}/export?`)
        ) {
          return new Response("title,url\nResourceVault Docs,https://example.com/docs\n", {
            status: 200,
            headers: {
              "Content-Type": "text/csv; charset=utf-8",
              "Content-Disposition": 'attachment; filename="vault-export.csv"',
              "X-Resource-Count": "1",
            },
          });
        }

        return jsonResponse(
          {
            error: {
              code: "NOT_FOUND",
              message: `Unhandled route ${req.method} ${req.pathAndQuery}`,
              requestId: "req-unhandled",
            },
          },
          404,
        );
      },
    });

    try {
      // 1. search_resources (also resolves & caches workspace via /api/v1/me)
      const searchRes = await harness.client.callTool({
        name: "search_resources",
        arguments: {
          q: "docs",
          view: "all",
          collectionId: TEST_COLLECTION_ID,
          tagIds: [TEST_TAG_ID_1],
          resourceTypes: ["bookmark", "documentation"],
          domain: "example.com",
          sort: "relevance",
          limit: 10,
        },
      });
      expect(searchRes.isError).toBeFalsy();
      const searchJson = parseToolJson(searchRes);
      expect(searchJson.totalCount).toBe(1);
      expect(searchJson.nextCursor).toBe("cursor-next");
      expect(harness.requests[0]?.pathAndQuery).toBe("/api/v1/me");
      expect(harness.requests[1]?.pathAndQuery).toContain("q=docs");
      expect(harness.requests[1]?.pathAndQuery).toContain("resourceTypes=bookmark");
      expect(harness.requests[1]?.pathAndQuery).toContain("resourceTypes=documentation");

      // 2. get_resource (workspaceId cached — no second /api/v1/me call)
      const getRes = await harness.client.callTool({
        name: "get_resource",
        arguments: { resourceId: TEST_RESOURCE_ID },
      });
      expect(getRes.isError).toBeFalsy();
      expect((parseToolJson(getRes).resource as ResourceDto).id).toBe(TEST_RESOURCE_ID);
      expect(harness.requests.filter((r) => r.pathAndQuery === "/api/v1/me")).toHaveLength(1);

      // 3. list_collections
      const colsRes = await harness.client.callTool({ name: "list_collections", arguments: {} });
      expect(colsRes.isError).toBeFalsy();
      expect(parseToolJson(colsRes).collections as CollectionDto[]).toHaveLength(1);

      // 4. list_tags
      const tagsRes = await harness.client.callTool({ name: "list_tags", arguments: {} });
      expect(tagsRes.isError).toBeFalsy();
      expect(parseToolJson(tagsRes).tags as TagDto[]).toHaveLength(2);

      // 5. create_resource
      const createRes = await harness.client.callTool({
        name: "create_resource",
        arguments: {
          title: "GitHub Repo",
          resourceTypeSlug: "github_repository",
          url: "https://github.com/example/resourcevault",
          description: "Repository link",
          notes: "Check README",
          collectionIds: [TEST_COLLECTION_ID],
          tagIds: [TEST_TAG_ID_1],
          isFavorite: true,
          metadata: { stars: 42 },
        },
      });
      expect(createRes.isError).toBeFalsy();
      const createReq = harness.requests.at(-1);
      expect(createReq?.method).toBe("POST");
      expect(createReq?.body).toMatchObject({
        title: "GitHub Repo",
        resourceTypeSlug: "github_repository",
        url: "https://github.com/example/resourcevault",
        notes: "Check README",
        isFavorite: true,
      });

      // 6. create_note
      const noteRes = await harness.client.callTool({
        name: "create_note",
        arguments: {
          title: "Architecture Notes",
          content: "# Heading\nBody text",
          description: "Quick summary",
        },
      });
      expect(noteRes.isError).toBeFalsy();
      const noteReq = harness.requests.at(-1);
      expect(noteReq?.body).toMatchObject({
        title: "Architecture Notes",
        resourceTypeSlug: "note",
        notes: "# Heading\nBody text",
        description: "Quick summary",
      });

      // 7a. update_resource WITH explicit expectedVersion (no extra GET)
      const countBeforeExplicit = harness.requests.length;
      const updateExplicitRes = await harness.client.callTool({
        name: "update_resource",
        arguments: {
          resourceId: TEST_RESOURCE_ID,
          expectedVersion: 2,
          title: "Updated Directly",
        },
      });
      expect(updateExplicitRes.isError).toBeFalsy();
      expect(harness.requests.slice(countBeforeExplicit).map((r) => r.method)).toEqual(["PATCH"]);

      // 7b. update_resource WITHOUT expectedVersion (fetches version first, then PATCHes)
      const countBeforeImplicit = harness.requests.length;
      const updateImplicitRes = await harness.client.callTool({
        name: "update_resource",
        arguments: {
          resourceId: TEST_RESOURCE_ID,
          title: "Updated Via Fetch",
        },
      });
      expect(updateImplicitRes.isError).toBeFalsy();
      expect(harness.requests.slice(countBeforeImplicit).map((r) => r.method)).toEqual([
        "GET",
        "PATCH",
      ]);
      expect(harness.requests.at(-1)?.body).toMatchObject({
        expectedVersion: 2,
        title: "Updated Via Fetch",
      });

      // 8a. tag_resource with IDs ONLY — must NOT touch /tags endpoints!
      const countBeforeTagIds = harness.requests.length;
      const tagIdsRes = await harness.client.callTool({
        name: "tag_resource",
        arguments: {
          resourceId: TEST_RESOURCE_ID,
          addTagIds: [TEST_TAG_ID_2],
          removeTagIds: [TEST_TAG_ID_1],
        },
      });
      expect(tagIdsRes.isError).toBeFalsy();
      const tagIdRequests = harness.requests.slice(countBeforeTagIds);
      expect(tagIdRequests.some((r) => r.pathAndQuery.includes("/tags"))).toBe(false);
      expect(tagIdRequests.at(-1)?.body).toMatchObject({
        expectedVersion: 2,
        tagIds: [TEST_TAG_ID_2],
      });

      // 8b. tag_resource with names (reuses existing 'docs', creates missing 'Self-Hosted', removes 'TypeScript')
      const countBeforeTagNames = harness.requests.length;
      const tagNamesRes = await harness.client.callTool({
        name: "tag_resource",
        arguments: {
          resourceId: TEST_RESOURCE_ID,
          addTagNames: ["docs", "Self-Hosted"],
          removeTagNames: ["typescript"],
        },
      });
      expect(tagNamesRes.isError).toBeFalsy();
      const tagNameRequests = harness.requests.slice(countBeforeTagNames);
      expect(
        tagNameRequests.filter((r) => r.pathAndQuery.endsWith("/tags") && r.method === "POST"),
      ).toHaveLength(1);
      expect(tagNameRequests.at(-1)?.body).toMatchObject({
        expectedVersion: 2,
        tagIds: [TEST_TAG_ID_2, TEST_TAG_ID_3],
      });

      // 9. manage_favorite
      const favRes = await harness.client.callTool({
        name: "manage_favorite",
        arguments: { resourceId: TEST_RESOURCE_ID, isFavorite: true },
      });
      expect(favRes.isError).toBeFalsy();
      expect((parseToolJson(favRes).resource as ResourceDto).isFavorite).toBe(true);

      // 10. manage_collections (create, update, add_resource, remove_resource, set_resource_collections, delete)
      const colCreateRes = await harness.client.callTool({
        name: "manage_collections",
        arguments: { action: "create", name: "Reading List" },
      });
      expect(colCreateRes.isError).toBeFalsy();
      expect((parseToolJson(colCreateRes).collection as CollectionDto).name).toBe("Reading List");

      const colUpdateRes = await harness.client.callTool({
        name: "manage_collections",
        arguments: { action: "update", collectionId: TEST_COLLECTION_ID, name: "Platform Eng" },
      });
      expect(colUpdateRes.isError).toBeFalsy();

      const colAddRes = await harness.client.callTool({
        name: "manage_collections",
        arguments: {
          action: "add_resource",
          collectionId: TEST_COLLECTION_ID_2,
          resourceId: TEST_RESOURCE_ID,
        },
      });
      expect(colAddRes.isError).toBeFalsy();
      expect(harness.requests.at(-1)?.body).toMatchObject({
        collectionIds: [TEST_COLLECTION_ID, TEST_COLLECTION_ID_2],
      });

      const colRemoveRes = await harness.client.callTool({
        name: "manage_collections",
        arguments: {
          action: "remove_resource",
          collectionId: TEST_COLLECTION_ID,
          resourceId: TEST_RESOURCE_ID,
        },
      });
      expect(colRemoveRes.isError).toBeFalsy();
      expect(harness.requests.at(-1)?.body).toMatchObject({
        collectionIds: [],
      });

      const colSetRes = await harness.client.callTool({
        name: "manage_collections",
        arguments: {
          action: "set_resource_collections",
          resourceId: TEST_RESOURCE_ID,
          collectionIds: [TEST_COLLECTION_ID_2],
          expectedVersion: 2,
        },
      });
      expect(colSetRes.isError).toBeFalsy();
      expect(harness.requests.at(-1)?.body).toMatchObject({
        expectedVersion: 2,
        collectionIds: [TEST_COLLECTION_ID_2],
      });

      const colDeleteRes = await harness.client.callTool({
        name: "manage_collections",
        arguments: { action: "delete", collectionId: TEST_COLLECTION_ID, confirm: true },
      });
      expect(colDeleteRes.isError).toBeFalsy();
      expect(parseToolJson(colDeleteRes).deletedId).toBe(TEST_COLLECTION_ID);

      // 11. archive_resource (defaults isArchived: true)
      const archiveRes = await harness.client.callTool({
        name: "archive_resource",
        arguments: { resourceId: TEST_RESOURCE_ID },
      });
      expect(archiveRes.isError).toBeFalsy();
      expect(harness.requests.at(-1)?.body).toEqual({ isArchived: true });

      // 12. restore_resource
      const restoreRes = await harness.client.callTool({
        name: "restore_resource",
        arguments: { resourceId: TEST_RESOURCE_ID },
      });
      expect(restoreRes.isError).toBeFalsy();
      expect(harness.requests.at(-1)?.pathAndQuery).toBe(
        `/api/v1/workspaces/${TEST_WS_ID}/resources/${TEST_RESOURCE_ID}/restore`,
      );

      // 13a. trash_resource (soft trash with confirm: true)
      const trashSoftRes = await harness.client.callTool({
        name: "trash_resource",
        arguments: { resourceId: TEST_RESOURCE_ID, confirm: true },
      });
      expect(trashSoftRes.isError).toBeFalsy();
      expect(parseToolJson(trashSoftRes).permanent).toBe(false);
      expect(harness.requests.at(-1)?.pathAndQuery).toBe(
        `/api/v1/workspaces/${TEST_WS_ID}/resources/${TEST_RESOURCE_ID}/trash`,
      );

      // 13b. trash_resource (permanent delete with confirm: true)
      const trashPermRes = await harness.client.callTool({
        name: "trash_resource",
        arguments: { resourceId: TEST_RESOURCE_ID, permanent: true, confirm: true },
      });
      expect(trashPermRes.isError).toBeFalsy();
      expect(parseToolJson(trashPermRes)).toMatchObject({
        permanent: true,
        deletedId: TEST_RESOURCE_ID,
      });
      expect(harness.requests.at(-1)?.method).toBe("DELETE");

      // 14. export_resources (raw CSV text response)
      const exportRes = await harness.client.callTool({
        name: "export_resources",
        arguments: { format: "csv", view: "all", q: "docs" },
      });
      expect(exportRes.isError).toBeFalsy();
      const exportJson = parseToolJson(exportRes);
      expect(exportJson).toMatchObject({
        format: "csv",
        filename: "vault-export.csv",
        contentType: "text/csv; charset=utf-8",
        resourceCount: 1,
      });
      expect(String(exportJson.content)).toContain("ResourceVault Docs,https://example.com/docs");
    } finally {
      await harness.close();
    }
  });

  it("handles input validation errors and 401/403/404/409 VERSION_CONFLICT API errors cleanly", async () => {
    let nextStatus = 401;
    const harness = await createConnectedHarness({
      workspaceId: TEST_WS_ID,
      handler: () => {
        if (nextStatus === 401) {
          return jsonResponse(
            {
              error: {
                code: "UNAUTHORIZED",
                message: "Invalid or revoked API token.",
                requestId: "req-401",
              },
            },
            401,
          );
        }
        if (nextStatus === 403) {
          return jsonResponse(
            {
              error: {
                code: "FORBIDDEN",
                message: "Token lacks resources:write scope.",
                requestId: "req-403",
              },
            },
            403,
          );
        }
        if (nextStatus === 404) {
          return jsonResponse(
            { error: { code: "NOT_FOUND", message: "Resource not found.", requestId: "req-404" } },
            404,
          );
        }
        return jsonResponse(
          {
            error: {
              code: "VERSION_CONFLICT",
              message: "Resource was updated by another session.",
              requestId: "req-409",
              details: {
                expectedVersion: 1,
                actualVersion: 3,
                currentEntity: makeResource({ version: 3 }),
              },
            },
          },
          409,
        );
      },
    });

    try {
      // Invalid UUID input
      const badUuid = await harness.client.callTool({
        name: "get_resource",
        arguments: { resourceId: "not-a-uuid" },
      });
      expect(badUuid.isError).toBe(true);
      expect(harness.requests).toHaveLength(0);

      // Disallowed URL protocol (javascript:)
      const badUrl = await harness.client.callTool({
        name: "create_resource",
        arguments: { title: "XSS Attempt", url: "javascript:alert(1)" },
      });
      expect(badUrl.isError).toBe(true);
      expect(harness.requests).toHaveLength(0);

      // update_resource with no fields
      const emptyUpdate = await harness.client.callTool({
        name: "update_resource",
        arguments: { resourceId: TEST_RESOURCE_ID },
      });
      expect(emptyUpdate.isError).toBe(true);
      expect(harness.requests).toHaveLength(0);

      // 401 UNAUTHORIZED
      nextStatus = 401;
      const res401 = await harness.client.callTool({
        name: "list_collections",
        arguments: {},
      });
      expect(res401.isError).toBe(true);
      expect(parseToolJson(res401).error).toMatchObject({
        code: "UNAUTHORIZED",
        statusCode: 401,
        requestId: "req-401",
      });

      // 403 FORBIDDEN
      nextStatus = 403;
      const res403 = await harness.client.callTool({
        name: "create_note",
        arguments: { title: "Denied", content: "No write scope" },
      });
      expect(res403.isError).toBe(true);
      expect(parseToolJson(res403).error).toMatchObject({
        code: "FORBIDDEN",
        statusCode: 403,
      });

      // 404 NOT_FOUND
      nextStatus = 404;
      const res404 = await harness.client.callTool({
        name: "get_resource",
        arguments: { resourceId: TEST_RESOURCE_ID },
      });
      expect(res404.isError).toBe(true);
      expect(parseToolJson(res404).error).toMatchObject({
        code: "NOT_FOUND",
        statusCode: 404,
      });

      // 409 VERSION_CONFLICT
      nextStatus = 409;
      const res409 = await harness.client.callTool({
        name: "update_resource",
        arguments: {
          resourceId: TEST_RESOURCE_ID,
          expectedVersion: 1,
          title: "Stale Edit",
        },
      });
      expect(res409.isError).toBe(true);
      expect(parseToolJson(res409).error).toMatchObject({
        code: "VERSION_CONFLICT",
        statusCode: 409,
        details: {
          expectedVersion: 1,
          actualVersion: 3,
        },
      });
    } finally {
      await harness.close();
    }
  });

  it("refuses unconfirmed trash_resource and manage_collections(delete) without calling API", async () => {
    const harness = await createConnectedHarness({
      workspaceId: TEST_WS_ID,
      handler: () => jsonResponse({ data: { deletedId: TEST_RESOURCE_ID } }),
    });

    try {
      // Soft trash without confirm
      const unconfirmedSoft = await harness.client.callTool({
        name: "trash_resource",
        arguments: { resourceId: TEST_RESOURCE_ID },
      });
      expect(unconfirmedSoft.isError).toBe(true);
      expect(JSON.stringify(parseToolJson(unconfirmedSoft))).toContain("Confirmation required");

      // Permanent delete with confirm: false
      const unconfirmedPerm = await harness.client.callTool({
        name: "trash_resource",
        arguments: { resourceId: TEST_RESOURCE_ID, permanent: true, confirm: false },
      });
      expect(unconfirmedPerm.isError).toBe(true);
      expect(JSON.stringify(parseToolJson(unconfirmedPerm))).toContain("Confirmation required");

      // Collection delete without confirm
      const unconfirmedColDelete = await harness.client.callTool({
        name: "manage_collections",
        arguments: { action: "delete", collectionId: TEST_COLLECTION_ID },
      });
      expect(unconfirmedColDelete.isError).toBe(true);
      expect(JSON.stringify(parseToolJson(unconfirmedColDelete))).toContain(
        "Confirmation required",
      );

      // Zero HTTP requests must have been sent
      expect(harness.requests).toHaveLength(0);
    } finally {
      await harness.close();
    }
  });

  it("enforces interactive MCP elicitation for trash_resource and manage_collections(delete) on accept and decline", async () => {
    let elicitResponse: {
      readonly action: "accept" | "decline" | "cancel";
      readonly content?: Record<string, unknown>;
    } = { action: "decline" };
    const elicitCalls: unknown[] = [];

    const harness = await createConnectedHarness({
      workspaceId: TEST_WS_ID,
      clientCapabilities: { elicitation: {} },
      onElicit: (params) => {
        elicitCalls.push(params);
        return elicitResponse;
      },
      handler: (req) => {
        if (req.method === "POST" && req.pathAndQuery.endsWith("/trash")) {
          return jsonResponse({ data: makeResource({ isTrashed: true }) });
        }
        if (req.method === "DELETE" && req.pathAndQuery.includes("/collections/")) {
          return jsonResponse({ data: { deletedId: TEST_COLLECTION_ID } });
        }
        return jsonResponse({ data: { deletedId: TEST_RESOURCE_ID } });
      },
    });

    try {
      // 1. Declined elicitation -> refuses trash_resource without calling API
      elicitResponse = { action: "decline" };
      const declined = await harness.client.callTool({
        name: "trash_resource",
        arguments: { resourceId: TEST_RESOURCE_ID },
      });
      expect(declined.isError).toBe(true);
      expect(JSON.stringify(parseToolJson(declined))).toContain("Confirmation required");
      expect(elicitCalls).toHaveLength(1);
      expect(harness.requests).toHaveLength(0);

      // 2. Accepted elicitation with confirm: false -> refuses without calling API
      elicitResponse = { action: "accept", content: { confirm: false } };
      const rejectedFalse = await harness.client.callTool({
        name: "manage_collections",
        arguments: { action: "delete", collectionId: TEST_COLLECTION_ID },
      });
      expect(rejectedFalse.isError).toBe(true);
      expect(elicitCalls).toHaveLength(2);
      expect(harness.requests).toHaveLength(0);

      // 3. Accepted elicitation with confirm: true -> executes trash_resource
      elicitResponse = { action: "accept", content: { confirm: true } };
      const acceptedTrash = await harness.client.callTool({
        name: "trash_resource",
        arguments: { resourceId: TEST_RESOURCE_ID },
      });
      expect(acceptedTrash.isError).toBeFalsy();
      expect(parseToolJson(acceptedTrash)).toMatchObject({
        permanent: false,
        confirmedVia: "elicitation",
      });
      expect(harness.requests).toHaveLength(1);
      expect(harness.requests[0]?.pathAndQuery).toContain("/trash");

      // 4. Accepted elicitation with confirm: true -> executes manage_collections(delete)
      const acceptedColDelete = await harness.client.callTool({
        name: "manage_collections",
        arguments: { action: "delete", collectionId: TEST_COLLECTION_ID },
      });
      expect(acceptedColDelete.isError).toBeFalsy();
      expect(parseToolJson(acceptedColDelete)).toMatchObject({
        action: "delete",
        deletedId: TEST_COLLECTION_ID,
        confirmedVia: "elicitation",
      });
      expect(harness.requests).toHaveLength(2);
      expect(harness.requests[1]?.method).toBe("DELETE");
    } finally {
      await harness.close();
    }
  });

  it("handles createMissingTags: false, workspaceId overrides, timeout/network errors, and manage_collections validation", async () => {
    const otherWsId = "99999999-9999-4999-8999-999999999999";

    const harness = await createConnectedHarness({
      workspaceId: TEST_WS_ID,
      handler: (req) => {
        if (req.pathAndQuery.includes(otherWsId)) {
          return jsonResponse(
            {
              error: {
                code: "FORBIDDEN",
                message: "API token is pinned to a different workspace.",
                requestId: "req-ws-pin",
              },
            },
            403,
          );
        }
        if (
          req.method === "GET" &&
          req.pathAndQuery === `/api/v1/workspaces/${TEST_WS_ID}/resources/${TEST_RESOURCE_ID}`
        ) {
          return jsonResponse({ data: makeResource() });
        }
        if (req.method === "GET" && req.pathAndQuery === `/api/v1/workspaces/${TEST_WS_ID}/tags`) {
          return jsonResponse({ data: [makeTag()] });
        }
        if (
          req.method === "GET" &&
          req.pathAndQuery.startsWith(`/api/v1/workspaces/${TEST_WS_ID}/export?`)
        ) {
          return new Response('{"schemaVersion":1,"resources":[]}', {
            status: 200,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Content-Disposition": 'attachment; filename="vault-export.json"',
              "X-Resource-Count": "0",
            },
          });
        }
        return jsonResponse({ data: makeResource() });
      },
    });

    try {
      // tag_resource with createMissingTags: false refuses unknown tag without PATCHing
      const missingTagRes = await harness.client.callTool({
        name: "tag_resource",
        arguments: {
          resourceId: TEST_RESOURCE_ID,
          addTagNames: ["NonExistentTag"],
          createMissingTags: false,
        },
      });
      expect(missingTagRes.isError).toBe(true);
      expect(parseToolJson(missingTagRes).error).toMatchObject({
        code: "NOT_FOUND",
        statusCode: 404,
      });
      expect(harness.requests.some((r) => r.method === "PATCH")).toBe(false);

      // Explicit workspaceId override forwards target workspace to API (so server enforces PAT pinning)
      const crossWsRes = await harness.client.callTool({
        name: "list_collections",
        arguments: { workspaceId: otherWsId },
      });
      expect(crossWsRes.isError).toBe(true);
      expect(parseToolJson(crossWsRes).error).toMatchObject({
        code: "FORBIDDEN",
        statusCode: 403,
      });
      expect(harness.requests.at(-1)?.pathAndQuery).toBe(
        `/api/v1/workspaces/${otherWsId}/collections`,
      );

      // export_resources defaults format to "json"
      const defaultExportRes = await harness.client.callTool({
        name: "export_resources",
        arguments: {},
      });
      expect(defaultExportRes.isError).toBeFalsy();
      expect(parseToolJson(defaultExportRes)).toMatchObject({
        format: "json",
        filename: "vault-export.json",
        resourceCount: 0,
      });

      // manage_collections action-specific required field validation
      const missingName = await harness.client.callTool({
        name: "manage_collections",
        arguments: { action: "create" },
      });
      expect(missingName.isError).toBe(true);
      expect(parseToolJson(missingName).error).toMatchObject({ code: "VALIDATION_ERROR" });

      const missingIds = await harness.client.callTool({
        name: "manage_collections",
        arguments: { action: "set_resource_collections", resourceId: TEST_RESOURCE_ID },
      });
      expect(missingIds.isError).toBe(true);
      expect(parseToolJson(missingIds).error).toMatchObject({ code: "VALIDATION_ERROR" });
    } finally {
      await harness.close();
    }

    // Timeout and network error sanitization on ResourceVaultHttpClient
    const timeoutError = new Error("The operation was aborted due to timeout");
    timeoutError.name = "TimeoutError";
    const timeoutClient = new ResourceVaultHttpClient({
      apiBaseUrl: TEST_API_BASE_URL,
      apiToken: TEST_TOKEN,
      timeoutMs: 2_000,
      fetch: vi.fn(async () => {
        throw timeoutError;
      }) as unknown as typeof globalThis.fetch,
    });
    await expect(timeoutClient.getMe()).rejects.toMatchObject({
      name: "ResourceVaultApiError",
      statusCode: 504,
      code: "REQUEST_TIMEOUT",
    });

    const netClient = new ResourceVaultHttpClient({
      apiBaseUrl: TEST_API_BASE_URL,
      apiToken: TEST_TOKEN,
      fetch: vi.fn(async () => {
        throw new TypeError(`Connection refused while sending ${TEST_TOKEN}`);
      }) as unknown as typeof globalThis.fetch,
    });
    let netCaught: ResourceVaultApiError | null = null;
    try {
      await netClient.getMe();
    } catch (error) {
      netCaught = error as ResourceVaultApiError;
    }
    expect(netCaught).toBeInstanceOf(ResourceVaultApiError);
    expect(netCaught?.statusCode).toBe(0);
    expect(netCaught?.code).toBe("NETWORK_ERROR");
    expect(netCaught?.message).not.toContain(TEST_TOKEN);
    expect(netCaught?.message).toContain("[REDACTED]");
  });
});
