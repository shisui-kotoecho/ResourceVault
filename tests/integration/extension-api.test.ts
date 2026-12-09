import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import {
  ApiServiceError,
  CollectionService,
  fail,
  getCurrentActorProfile,
  getHealthReport,
  ok,
  ResourceService,
  SearchService,
  SyncService,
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
import { and, eq, schema, sql } from "@rv/database";
import { createTestDatabase, type TestDatabaseHandle } from "@rv/database/testing";
import {
  buildSelectionNotePayload,
  clearExtensionAuth,
  createInMemoryStorageArea,
  ExtensionApiClient,
  ExtensionApiError,
  findMatchingSavedResource,
  loadExtensionState,
  saveExtensionConfig,
  syncExtensionWorkspace,
  updateExtensionSyncCache,
} from "@rv/extension";
import type { ActorContext } from "@rv/types";
import {
  createCollectionSchema,
  createResourceSchema,
  createTagSchema,
  resourceListQuerySchema,
  toggleFavoriteSchema,
  updateResourceSchema,
  uuidSchema,
} from "@rv/validation";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const APP_BASE_URL = "http://localhost:3000";

interface TestUser {
  readonly actor: ActorContext;
  readonly personalWorkspaceId: string;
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

async function expectExtensionError(
  promise: Promise<unknown>,
  expectedStatus: number,
  expectedCode?: string,
): Promise<ExtensionApiError> {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ExtensionApiError);
  const apiError = caught as ExtensionApiError;
  expect(apiError.statusCode).toBe(expectedStatus);
  if (expectedCode) {
    expect(apiError.code).toBe(expectedCode);
  }
  return apiError;
}

/**
 * In-process Node HTTP server exposing the exact ResourceVault HTTP API routes used by
 * the browser extension (`/api/health`, `/api/v1/me`, `/resources`, `/resources/:id`,
 * `/resources/:id/favorite`, `/collections`, `/tags`, `/sync/state`, `/sync/changes`),
 * backed by real `@rv/auth` (`requireActorFromHeaders`) + real `@rv/api` services + PostgreSQL 17.
 */
async function startLiveExtensionApiServer(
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
  const syncService = new SyncService(db);

  const server = createServer((req, res) => {
    void (async () => {
      const requestId = randomUUID();
      try {
        const method = (req.method ?? "GET").toUpperCase();
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        const pathname = url.pathname.replace(/\/+$/, "") || "/";

        // Public GET /api/health (zero private data)
        if (method === "GET" && pathname === "/api/health") {
          const report = await getHealthReport({
            checkDb: async () => {
              const started = Date.now();
              await db.execute(sql`SELECT 1`);
              return { status: "connected", latencyMs: Date.now() - started };
            },
            checkStorage: async () => ({ status: "ok", provider: "local" }),
          });
          writeJson(res, report.status === "ok" ? 200 : 503, ok(report));
          return;
        }

        // All /api/v1/* endpoints require verified session or Bearer PAT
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

        // /resources/:id/favorite
        if (
          section === "resources" &&
          segments.length === 4 &&
          entityId &&
          subAction === "favorite" &&
          method === "POST"
        ) {
          const resourceId = parseUuidOrThrow(entityId, "id");
          const body = await readJsonBody(req, true);
          const input = toggleFavoriteSchema.parse(body);
          const updated = await resourceService.toggleFavorite(actor, wsId, resourceId, input);
          writeJson(res, 200, ok(updated));
          return;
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

        // /sync/state
        if (
          section === "sync" &&
          segments.length === 3 &&
          entityId === "state" &&
          method === "GET"
        ) {
          const state = await syncService.getSyncState(actor, wsId);
          writeJson(res, 200, ok(state));
          return;
        }

        // /sync/changes
        if (
          section === "sync" &&
          segments.length === 3 &&
          entityId === "changes" &&
          method === "GET"
        ) {
          const query = extractQueryParams(url.searchParams);
          const delta = await syncService.getChanges(actor, wsId, query);
          writeJson(
            res,
            200,
            ok(delta, {
              latestSyncSeq: delta.latestSeq,
            }),
          );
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
            error instanceof Error ? error.message : "Unexpected extension API test server error.",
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

describe("ResourceVault Browser Extension — Real PostgreSQL 17 + Live HTTP Integration", () => {
  let dbHandle: TestDatabaseHandle;
  let auth: AuthInstance;
  let workspaceService: WorkspaceService;
  let tokenService: ApiTokenService;
  let resourceService: ResourceService;
  let collectionService: CollectionService;
  let tagService: TagService;
  let liveApi: Awaited<ReturnType<typeof startLiveExtensionApiServer>>;

  let userA: TestUser;
  let userB: TestUser;
  let teamMember: TestUser;

  let readWritePatId: string;
  let readWritePatToken: string;

  async function registerUser(name: string, email: string): Promise<TestUser> {
    const signUp = await postAuth(auth, "/api/auth/sign-up/email", {
      name,
      email,
      password: "ExtensionIntegrationPassword123!",
    });
    expect(signUp.status).toBe(200);

    const signIn = await postAuth(auth, "/api/auth/sign-in/email", {
      email,
      password: "ExtensionIntegrationPassword123!",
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
      AUTH_SECRET: "extension-integration-test-secret-with-at-least-32-chars",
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
    collectionService = new CollectionService(dbHandle.db);
    tagService = new TagService(dbHandle.db);

    userA = await registerUser("Extension Owner A", "ext-owner-a@example.com");
    userB = await registerUser("Extension Owner B", "ext-owner-b@example.com");
    teamMember = await registerUser("Extension Team Editor", "ext-team-editor@example.com");

    liveApi = await startLiveExtensionApiServer(dbHandle.db, auth);
  });

  afterAll(async () => {
    await liveApi.close();
    await dbHandle.close();
  });

  it("1. rejects unauthenticated, invalid, and revoked extension PATs with 401 while exposing zero private data", async () => {
    // Seed a private resource so we can verify zero data leaks on unauthenticated requests
    const privateItem = await resourceService.create(userA.actor, userA.personalWorkspaceId, {
      title: "Top Secret Private Architecture Spec",
      url: "https://internal.example.com/secret-spec",
      resourceTypeSlug: "documentation",
    });

    // Unauthenticated raw requests to protected routes MUST return 401 with zero private data
    const protectedEndpoints = [
      "/api/v1/me",
      `/api/v1/workspaces/${userA.personalWorkspaceId}/resources`,
      `/api/v1/workspaces/${userA.personalWorkspaceId}/collections`,
      `/api/v1/workspaces/${userA.personalWorkspaceId}/tags`,
      `/api/v1/workspaces/${userA.personalWorkspaceId}/sync/state`,
      `/api/v1/workspaces/${userA.personalWorkspaceId}/sync/changes?since=0`,
    ];

    for (const endpoint of protectedEndpoints) {
      const response = await fetch(`${liveApi.baseUrl}${endpoint}`, {
        headers: {
          "X-RV-Client": "extension",
          Accept: "application/json",
        },
      });
      expect(response.status, `${endpoint} must return 401`).toBe(401);
      const rawText = await response.text();
      expect(rawText).not.toContain(privateItem.title);
      expect(rawText).not.toContain("secret-spec");
      expect(rawText).not.toContain("ext-owner-a@example.com");
    }

    // Invalid / nonexistent rv_live_ PAT rejected with 401 ExtensionApiError
    const forgedToken = "rv_live_nonexistent_extension_token_0123456789";
    const forgedClient = new ExtensionApiClient({
      serverUrl: liveApi.baseUrl,
      apiToken: forgedToken,
    });

    // Public /api/health works without exposing private workspace data
    const health = await forgedClient.checkHealth();
    expect(health.status).toBe("ok");
    expect(health.service).toBe("resourcevault");
    expect(health.checks.database.status).toBe("connected");
    expect(JSON.stringify(health)).not.toContain(privateItem.title);

    const forgedMeErr = await expectExtensionError(forgedClient.getMe(), 401);
    expect(forgedMeErr.isUnauthorized).toBe(true);
    expect(forgedMeErr.message).not.toContain(forgedToken);

    const forgedSearchErr = await expectExtensionError(
      forgedClient.searchResources(userA.personalWorkspaceId),
      401,
    );
    expect(forgedSearchErr.isUnauthorized).toBe(true);

    // Mint a real PAT, save config to local storage, verify live connection, revoke it, and clear auth
    const revocablePat = await tokenService.createToken(userA.actor, {
      workspaceId: userA.personalWorkspaceId,
      name: "Chrome Revocable Test PAT",
      scopes: ["resources:read", "collections:read", "tags:read"],
      channelHint: "extension",
    });

    const storage = createInMemoryStorageArea();
    const client = new ExtensionApiClient({
      serverUrl: liveApi.baseUrl,
      apiToken: revocablePat.token,
    });

    const profile = await client.getMe();
    expect(profile.userId).toBe(userA.actor.userId);
    expect(profile.channel).toBe("extension");
    expect(profile.apiTokenId).toBe(revocablePat.record.id);
    expect(profile.tokenWorkspaceId).toBe(userA.personalWorkspaceId);

    const savedConfig = await saveExtensionConfig(storage, {
      serverUrl: `${liveApi.baseUrl}/`,
      apiToken: revocablePat.token,
      workspaceId: userA.personalWorkspaceId,
      workspaceName: profile.workspaces[0]?.name ?? "Personal",
      userEmail: profile.email,
      tokenScopes: profile.tokenScopes,
    });
    expect(savedConfig.serverUrl).toBe(liveApi.baseUrl);
    expect(savedConfig.apiToken).toBe(revocablePat.token);

    // Revoke the PAT on the server -> immediately rejected with 401
    await tokenService.revokeToken(userA.actor, userA.personalWorkspaceId, revocablePat.record.id);

    const revokedErr = await expectExtensionError(client.getMe(), 401);
    expect(revokedErr.isUnauthorized).toBe(true);

    const revokedSync = await syncExtensionWorkspace({
      client,
      storage,
      workspaceId: userA.personalWorkspaceId,
    });
    expect(revokedSync.status).toBe("unauthorized");

    // clearExtensionAuth wipes credentials/cache while keeping serverUrl for easy reconnect
    const cleared = await clearExtensionAuth(storage);
    expect(cleared.serverUrl).toBe(liveApi.baseUrl);
    expect(cleared.apiToken).toBeNull();
    expect(cleared.workspaceId).toBeNull();
    expect(cleared.userEmail).toBeNull();
    expect(cleared.cachedCollections).toHaveLength(0);
    expect(cleared.cachedTags).toHaveLength(0);
    expect(cleared.lastSyncSeq).toBeNull();

    const reloaded = await loadExtensionState(storage);
    expect(reloaded.apiToken).toBeNull();
    expect("password" in reloaded).toBe(false);
  });

  it("2. allows read-only extension PAT to sync collections/tags & check duplicates, while denying all writes (403)", async () => {
    const existingCol = await collectionService.create(userA.actor, userA.personalWorkspaceId, {
      name: "Read-Only Reference",
      description: "Collection synced by read-only extension PAT",
    });
    const existingTag = await tagService.create(userA.actor, userA.personalWorkspaceId, {
      name: "read-only-tag",
      color: "blue",
    });
    const savedDoc = await resourceService.create(userA.actor, userA.personalWorkspaceId, {
      title: "MDN WebExtensions Reference",
      url: "https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions",
      resourceTypeSlug: "documentation",
      collectionIds: [existingCol.id],
      tagIds: [existingTag.id],
    });

    const readOnlyPat = await tokenService.createToken(userA.actor, {
      workspaceId: userA.personalWorkspaceId,
      name: "Firefox Read-Only Extension",
      scopes: ["resources:read", "collections:read", "tags:read"],
      channelHint: "extension",
    });

    const storage = createInMemoryStorageArea();
    await saveExtensionConfig(storage, {
      serverUrl: liveApi.baseUrl,
      apiToken: readOnlyPat.token,
      workspaceId: userA.personalWorkspaceId,
    });

    const roClient = new ExtensionApiClient({
      serverUrl: liveApi.baseUrl,
      apiToken: readOnlyPat.token,
    });

    // Syncing collections/tags succeeds
    const syncResult = await syncExtensionWorkspace({
      client: roClient,
      storage,
      workspaceId: userA.personalWorkspaceId,
    });
    expect(syncResult.status).toBe("synced");
    expect(syncResult.fullResyncPerformed).toBe(true);
    expect(syncResult.collections.some((c) => c.id === existingCol.id)).toBe(true);
    expect(syncResult.tags.some((t) => t.id === existingTag.id)).toBe(true);

    // Checking duplicates succeeds (including URL normalization with tracking params)
    const searchRes = await roClient.searchResources(userA.personalWorkspaceId, {
      domain: "developer.mozilla.org",
      limit: 20,
    });
    const duplicate = findMatchingSavedResource(
      "https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/?utm_source=extension_test",
      searchRes.items,
    );
    expect(duplicate?.id).toBe(savedDoc.id);

    // Saving a page MUST be denied (403)
    const createPageErr = await expectExtensionError(
      roClient.createResource(userA.personalWorkspaceId, {
        title: "Blocked Page Save",
        url: "https://example.com/blocked-page",
        resourceTypeSlug: "bookmark",
      }),
      403,
    );
    expect(createPageErr.isForbidden).toBe(true);

    // Saving selected text MUST be denied (403)
    const selectionPayload = buildSelectionNotePayload({
      selectedText: "Extension read-only tokens must never create notes.",
      pageTitle: "Security Policy",
      pageUrl: "https://example.com/security",
    });
    const createNoteErr = await expectExtensionError(
      roClient.createResource(userA.personalWorkspaceId, {
        title: selectionPayload.title,
        url: selectionPayload.url,
        description: selectionPayload.description,
        notes: selectionPayload.notes,
        resourceTypeSlug: selectionPayload.resourceTypeSlug,
        metadata: selectionPayload.metadata,
      }),
      403,
    );
    expect(createNoteErr.isForbidden).toBe(true);

    // Creating an inline tag MUST be denied (403)
    const createTagErr = await expectExtensionError(
      roClient.createTag(userA.personalWorkspaceId, {
        name: "blocked-inline-tag",
        color: "rose",
      }),
      403,
    );
    expect(createTagErr.isForbidden).toBe(true);

    // Updating or favoriting existing resource MUST be denied (403)
    await expectExtensionError(
      roClient.updateResource(userA.personalWorkspaceId, savedDoc.id, {
        expectedVersion: savedDoc.version,
        title: "Blocked Edit",
      }),
      403,
    );
    await expectExtensionError(
      roClient.toggleFavorite(userA.personalWorkspaceId, savedDoc.id, true),
      403,
    );
  });

  it("3. supports full read+write lifecycle: save page, inline tag, duplicate detection with UTM params, optimistic 409 edit, selection note, and live delta + fullResyncRequired sync", async () => {
    const baseCollection = await collectionService.create(userA.actor, userA.personalWorkspaceId, {
      name: "Engineering Deep Dives",
      description: "Saved from browser extension",
    });
    const existingTag = await tagService.create(userA.actor, userA.personalWorkspaceId, {
      name: "postgresql",
      color: "cyan",
    });

    const rwPat = await tokenService.createToken(userA.actor, {
      workspaceId: userA.personalWorkspaceId,
      name: "Chrome Primary Read+Save",
      scopes: ["resources:read", "resources:write", "collections:read", "tags:read", "tags:write"],
      channelHint: "extension",
    });
    readWritePatId = rwPat.record.id;
    readWritePatToken = rwPat.token;

    const storage = createInMemoryStorageArea();
    await saveExtensionConfig(storage, {
      serverUrl: liveApi.baseUrl,
      apiToken: readWritePatToken,
      workspaceId: userA.personalWorkspaceId,
      userEmail: userA.actor.email,
      tokenScopes: rwPat.record.scopes,
    });

    const client = new ExtensionApiClient({
      serverUrl: liveApi.baseUrl,
      apiToken: readWritePatToken,
    });

    // Initial full sync
    const initialSync = await syncExtensionWorkspace({
      client,
      storage,
      workspaceId: userA.personalWorkspaceId,
    });
    expect(initialSync.status).toBe("synced");
    expect(initialSync.fullResyncPerformed).toBe(true);
    expect(initialSync.latestSeq).not.toBeNull();
    expect(initialSync.collections.some((c) => c.id === baseCollection.id)).toBe(true);
    expect(initialSync.tags.some((t) => t.id === existingTag.id)).toBe(true);

    // Create an inline tag directly from the extension
    const inlineTag = await client.createTag(userA.personalWorkspaceId, {
      name: "fts-indexing",
      color: "purple",
    });
    expect(inlineTag.slug).toBe("fts-indexing");
    expect(inlineTag.color).toBe("purple");

    // Save current page with title, description, collection, existing + inline tags, and favorite=true
    const canonicalPageUrl = "https://docs.pg17.example.org/guides/full-text-search";
    const savedPage = await client.createResource(userA.personalWorkspaceId, {
      title: "PostgreSQL 17 Full-Text Search Architecture",
      url: canonicalPageUrl,
      description: "Comprehensive walkthrough of tsvector triggers and pg_trgm indexes.",
      notes: "Revisit weighted GIN index tuning section.",
      resourceTypeSlug: "article",
      collectionIds: [baseCollection.id],
      tagIds: [existingTag.id, inlineTag.id],
      isFavorite: true,
    });

    expect(savedPage.title).toBe("PostgreSQL 17 Full-Text Search Architecture");
    expect(savedPage.isFavorite).toBe(true);
    expect(savedPage.version).toBe(1);
    expect(savedPage.collections.map((c) => c.id)).toContain(baseCollection.id);
    expect(savedPage.tags.map((t) => t.id)).toEqual(
      expect.arrayContaining([existingTag.id, inlineTag.id]),
    );

    // Duplicate-URL detection on revisit — even when `?utm_source=newsletter` & hash are appended!
    const candidates = await client.searchResources(userA.personalWorkspaceId, {
      domain: "docs.pg17.example.org",
      limit: 20,
    });
    const matchedDuplicate = findMatchingSavedResource(
      "https://www.docs.pg17.example.org/guides/full-text-search/?utm_source=newsletter&ref=hn#ranking",
      candidates.items,
    );
    expect(matchedDuplicate).not.toBeNull();
    expect(matchedDuplicate!.id).toBe(savedPage.id);

    // Update the existing saved resource with matching `expectedVersion`
    const updatedPage = await client.updateResource(userA.personalWorkspaceId, savedPage.id, {
      expectedVersion: savedPage.version,
      title: "PostgreSQL 17 Full-Text Search & Trigrams (Edited via Extension)",
      description: "Updated summary after reading benchmarks.",
    });
    expect(updatedPage.version).toBe(2);
    expect(updatedPage.title).toBe(
      "PostgreSQL 17 Full-Text Search & Trigrams (Edited via Extension)",
    );

    // Toggle favorite false -> true via extension endpoint
    const unfavorited = await client.toggleFavorite(userA.personalWorkspaceId, savedPage.id, false);
    expect(unfavorited.isFavorite).toBe(false);
    const refavorited = await client.toggleFavorite(userA.personalWorkspaceId, savedPage.id, true);
    expect(refavorited.isFavorite).toBe(true);

    // Stale `expectedVersion` MUST surface 409 VERSION_CONFLICT with `currentEntity` and NEVER overwrite!
    const conflictErr = await expectExtensionError(
      client.updateResource(userA.personalWorkspaceId, savedPage.id, {
        expectedVersion: 1, // Stale! Server is now at refavorited.version
        title: "Stale Popup Tab Overwrite Attempt",
      }),
      409,
      "VERSION_CONFLICT",
    );
    expect(conflictErr.isVersionConflict).toBe(true);
    const conflictDetails = conflictErr.getVersionConflictDetails();
    expect(conflictDetails).not.toBeNull();
    expect(conflictDetails!.expectedVersion).toBe(1);
    expect(conflictDetails!.actualVersion).toBe(refavorited.version);
    expect(conflictDetails!.currentEntity.id).toBe(savedPage.id);
    expect(conflictDetails!.currentEntity.title).toBe(
      "PostgreSQL 17 Full-Text Search & Trigrams (Edited via Extension)",
    );

    // Confirm server copy was NOT silently overwritten
    const verifiedFresh = await client.getResource(userA.personalWorkspaceId, savedPage.id);
    expect(verifiedFresh.title).toBe(
      "PostgreSQL 17 Full-Text Search & Trigrams (Edited via Extension)",
    );

    // Save selected text as a `note` resource using `buildSelectionNotePayload`
    const notePayload = buildSelectionNotePayload({
      selectedText:
        "GIN indexes accelerate composite tsvector lookups while pg_trgm catches typo-tolerant matches.",
      pageTitle: "PostgreSQL 17 Full-Text Search Architecture",
      pageUrl: canonicalPageUrl,
    });
    expect(notePayload.resourceTypeSlug).toBe("note");
    expect(notePayload.notes).toContain("> GIN indexes accelerate composite tsvector lookups");
    expect(notePayload.notes).toContain(canonicalPageUrl);

    const savedNote = await client.createResource(userA.personalWorkspaceId, {
      title: notePayload.title,
      url: notePayload.url,
      description: notePayload.description,
      notes: notePayload.notes,
      resourceTypeSlug: notePayload.resourceTypeSlug,
      collectionIds: [baseCollection.id],
      tagIds: [inlineTag.id],
      metadata: notePayload.metadata,
    });
    expect(savedNote.resourceType.slug).toBe("note");
    expect(savedNote.content).toContain("> GIN indexes accelerate composite tsvector lookups");
    expect(savedNote.url).toBe(canonicalPageUrl);

    // Live incremental delta sync: create a new collection & tag from Web session, then sync extension
    const deltaCol = await collectionService.create(userA.actor, userA.personalWorkspaceId, {
      name: "Delta Synced Reading List",
    });
    const deltaTag = await tagService.create(userA.actor, userA.personalWorkspaceId, {
      name: "delta-synced",
      color: "emerald",
    });

    const deltaSync = await syncExtensionWorkspace({
      client,
      storage,
      workspaceId: userA.personalWorkspaceId,
    });
    expect(deltaSync.status).toBe("synced");
    expect(deltaSync.fullResyncPerformed).toBe(false);
    expect(deltaSync.changesApplied).toBeGreaterThan(0);
    expect(deltaSync.latestSeq).toBeGreaterThan(initialSync.latestSeq ?? 0);
    expect(deltaSync.collections.some((c) => c.id === deltaCol.id)).toBe(true);
    expect(deltaSync.tags.some((t) => t.id === deltaTag.id)).toBe(true);

    // Verify `fullResyncRequired` recovery when extension cursor is out of range (e.g., ahead of restored DB)
    const aheadSeq = (deltaSync.latestSeq ?? 0) + 50_000;
    const rawAheadDelta = await client.getSyncChanges(userA.personalWorkspaceId, {
      since: aheadSeq,
      includeEntities: true,
    });
    expect(rawAheadDelta.fullResyncRequired).toBe(true);

    await updateExtensionSyncCache(storage, {
      workspaceId: userA.personalWorkspaceId,
      lastSyncSeq: aheadSeq,
      lastSyncedAt: new Date().toISOString(),
      cachedCollections: [],
      cachedTags: [],
    });

    const recoveredSync = await syncExtensionWorkspace({
      client,
      storage,
      workspaceId: userA.personalWorkspaceId,
    });
    expect(recoveredSync.status).toBe("synced");
    expect(recoveredSync.fullResyncPerformed).toBe(true);
    expect(recoveredSync.latestSeq).toBe(deltaSync.latestSeq);
    expect(recoveredSync.collections.some((c) => c.id === deltaCol.id)).toBe(true);
    expect(recoveredSync.tags.some((t) => t.id === deltaTag.id)).toBe(true);

    const finalState = await loadExtensionState(storage);
    expect(finalState.lastSyncSeq).toBe(deltaSync.latestSeq);
  });

  it("4. enforces strict multi-user isolation and immediate runtime editor -> viewer role downgrade", async () => {
    const userAPrivate = await resourceService.create(userA.actor, userA.personalWorkspaceId, {
      title: "User A Confidential Vault Entry",
      url: "https://private.user-a.example/vault",
      resourceTypeSlug: "bookmark",
    });

    // User B mints an extension PAT pinned to User B's personal workspace
    const userBPat = await tokenService.createToken(userB.actor, {
      workspaceId: userB.personalWorkspaceId,
      name: "User B Chrome Extension",
      scopes: ["resources:read", "resources:write", "collections:read", "tags:read", "tags:write"],
      channelHint: "extension",
    });

    const userBClient = new ExtensionApiClient({
      serverUrl: liveApi.baseUrl,
      apiToken: userBPat.token,
    });

    // User B's own workspace search returns ZERO of User A's items
    const ownSearch = await userBClient.searchResources(userB.personalWorkspaceId, {
      q: "Confidential Vault Entry",
    });
    expect(ownSearch.items).toHaveLength(0);

    // User B attempting to access User A's workspace receives 403
    await expectExtensionError(userBClient.searchResources(userA.personalWorkspaceId), 403);
    await expectExtensionError(userBClient.listCollections(userA.personalWorkspaceId), 403);
    await expectExtensionError(userBClient.listTags(userA.personalWorkspaceId), 403);
    await expectExtensionError(userBClient.getSyncState(userA.personalWorkspaceId), 403);
    await expectExtensionError(
      userBClient.getSyncChanges(userA.personalWorkspaceId, { since: 0 }),
      403,
    );
    await expectExtensionError(
      userBClient.createResource(userA.personalWorkspaceId, {
        title: "Cross-tenant injection",
        url: "https://evil.example.com",
      }),
      403,
    );
    await expectExtensionError(
      userBClient.getResource(userA.personalWorkspaceId, userAPrivate.id),
      403,
    );
    await expectExtensionError(
      userBClient.updateResource(userA.personalWorkspaceId, userAPrivate.id, {
        expectedVersion: userAPrivate.version,
        title: "Tampered by User B",
      }),
      403,
    );

    // User B looking up User A's resource ID inside User B's own workspace receives 404 (anti-enumeration)
    await expectExtensionError(
      userBClient.getResource(userB.personalWorkspaceId, userAPrivate.id),
      404,
    );
    await expectExtensionError(
      userBClient.updateResource(userB.personalWorkspaceId, userAPrivate.id, {
        expectedVersion: userAPrivate.version,
        title: "Cross-workspace ID tamper",
      }),
      404,
    );

    // Verify User A's resource is untouched
    const stillIntact = await resourceService.getById(
      userA.actor,
      userA.personalWorkspaceId,
      userAPrivate.id,
    );
    expect(stillIntact.title).toBe("User A Confidential Vault Entry");

    // Team workspace runtime role downgrade: editor -> viewer immediately revokes extension write access!
    const [teamWs] = await dbHandle.db
      .insert(schema.workspaces)
      .values({
        name: "Extension Security Team",
        slug: "extension-security-team",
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
      name: "Team Editor Extension PAT",
      scopes: ["resources:read", "resources:write", "collections:read", "tags:read", "tags:write"],
      channelHint: "extension",
    });

    const editorClient = new ExtensionApiClient({
      serverUrl: liveApi.baseUrl,
      apiToken: editorPat.token,
    });

    // Before downgrade: editor CAN save a page and create an inline tag
    const preTag = await editorClient.createTag(teamWs!.id, {
      name: "pre-downgrade",
      color: "emerald",
    });
    const preResource = await editorClient.createResource(teamWs!.id, {
      title: "Team Editor Saved Page",
      url: "https://team.example.com/pre-downgrade",
      tagIds: [preTag.id],
    });
    expect(preResource.title).toBe("Team Editor Saved Page");

    // Runtime downgrade editor -> viewer in PostgreSQL
    await dbHandle.db
      .update(schema.workspaceMembers)
      .set({ role: "viewer" })
      .where(
        and(
          eq(schema.workspaceMembers.workspaceId, teamWs!.id),
          eq(schema.workspaceMembers.userId, teamMember.actor.userId),
        ),
      );

    // Immediately after downgrade: the EXACT SAME PAT is blocked from ALL writes (403)
    const blockedSave = await expectExtensionError(
      editorClient.createResource(teamWs!.id, {
        title: "Blocked Post-Downgrade Page",
        url: "https://team.example.com/post-downgrade",
      }),
      403,
    );
    expect(blockedSave.isForbidden).toBe(true);

    const blockedEdit = await expectExtensionError(
      editorClient.updateResource(teamWs!.id, preResource.id, {
        expectedVersion: preResource.version,
        title: "Blocked Post-Downgrade Edit",
      }),
      403,
    );
    expect(blockedEdit.isForbidden).toBe(true);

    const blockedFavorite = await expectExtensionError(
      editorClient.toggleFavorite(teamWs!.id, preResource.id, true),
      403,
    );
    expect(blockedFavorite.isForbidden).toBe(true);

    const blockedTag = await expectExtensionError(
      editorClient.createTag(teamWs!.id, {
        name: "blocked-post-downgrade-tag",
        color: "rose",
      }),
      403,
    );
    expect(blockedTag.isForbidden).toBe(true);

    // While read & sync operations continue to work for the downgraded viewer
    const allowedRead = await editorClient.getResource(teamWs!.id, preResource.id);
    expect(allowedRead.id).toBe(preResource.id);

    const teamStorage = createInMemoryStorageArea();
    const allowedSync = await syncExtensionWorkspace({
      client: editorClient,
      storage: teamStorage,
      workspaceId: teamWs!.id,
    });
    expect(allowedSync.status).toBe("synced");
    expect(allowedSync.tags.some((t) => t.id === preTag.id)).toBe(true);
  });

  it("5. records actorType === 'extension' and apiTokenId in PostgreSQL schema.auditLogs for every extension write", async () => {
    expect(readWritePatId).toBeTruthy();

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
          eq(schema.auditLogs.apiTokenId, readWritePatId),
        ),
      );

    // Token issuance itself was performed by User A's web session
    const tokenCreateRow = allTokenAuditRows.find((row) => row.action === "token.create");
    expect(tokenCreateRow?.actorType).toBe("web");

    // Every single extension write using that PAT MUST record actorType === "extension" & apiTokenId === readWritePatId
    const extensionWriteRows = allTokenAuditRows.filter((row) => row.action !== "token.create");
    expect(extensionWriteRows.length).toBeGreaterThanOrEqual(6);

    for (const row of extensionWriteRows) {
      expect(row.actorType).toBe("extension");
      expect(row.apiTokenId).toBe(readWritePatId);
      expect(row.actorUserId).toBe(userA.actor.userId);
    }

    const recordedActions = new Set(extensionWriteRows.map((row) => row.action));
    expect(recordedActions.has("tag.create")).toBe(true);
    expect(recordedActions.has("resource.create")).toBe(true);
    expect(recordedActions.has("resource.update")).toBe(true);
    expect(recordedActions.has("resource.favorite")).toBe(true);
    expect(recordedActions.has("resource.unfavorite")).toBe(true);
  });
});
