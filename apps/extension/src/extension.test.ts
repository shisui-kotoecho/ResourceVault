import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  CollectionDto,
  CurrentActorProfileDto,
  ResourceDto,
  SyncChangesResponseDto,
  SyncStateDto,
  TagDto,
} from "@rv/types";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  BADGE_COLORS,
  CONTEXT_MENU_IDS,
  EXTENSION_COMMANDS,
  EXTENSION_STORAGE_KEY,
  ExtensionApiClient,
  ExtensionApiError,
  buildSelectionNotePayload,
  clearExtensionAuth,
  consumePendingDraft,
  createInMemoryStorageArea,
  extractActiveTabMetadata,
  findMatchingSavedResource,
  isCapturablePageUrl,
  loadExtensionState,
  normalizePageUrlForComparison,
  normalizeServerOriginPattern,
  redactExtensionSecret,
  registerExtensionBackgroundHandlers,
  saveExtensionConfig,
  savePendingDraft,
  syncExtensionWorkspace,
  updateExtensionSyncCache,
  validateExtensionConfig,
  type ContextMenuClickInfo,
  type ContextMenuCreateProperties,
  type ExtensionBrowserAdapter,
  type ExtensionTab,
} from "./index";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const extensionRoot = path.resolve(__dirname, "..");

const TEST_WORKSPACE_ID = "01955555-5555-7555-8555-555555555555";
const TEST_TOKEN = "rv_live_test_token_1234567890abcdef";
const TEST_SERVER_URL = "https://vault.example.com";

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeCollection(overrides: Partial<CollectionDto> = {}): CollectionDto {
  return {
    id: "01955555-5555-7555-8555-000000000001",
    workspaceId: TEST_WORKSPACE_ID,
    parentId: null,
    name: "Engineering",
    slug: "engineering",
    description: null,
    icon: "code-2",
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
    id: "01955555-5555-7555-8555-000000000010",
    workspaceId: TEST_WORKSPACE_ID,
    name: "TypeScript",
    slug: "typescript",
    color: "blue",
    resourceCount: 5,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeResource(overrides: Partial<ResourceDto> = {}): ResourceDto {
  return {
    id: "01955555-5555-7555-8555-000000000100",
    workspaceId: TEST_WORKSPACE_ID,
    ownerId: "01955555-5555-7555-8555-000000000999",
    updatedById: "01955555-5555-7555-8555-000000000999",
    resourceTypeId: "01955555-5555-7555-8555-000000000200",
    resourceType: {
      id: "01955555-5555-7555-8555-000000000200",
      workspaceId: null,
      slug: "bookmark",
      label: "Bookmark",
      icon: "bookmark",
      color: "blue",
      isSystem: true,
      schemaHint: {},
    },
    title: "ResourceVault Docs",
    url: "https://docs.example.com/guide",
    normalizedUrl: "https://docs.example.com/guide",
    domain: "docs.example.com",
    description: "Official guide",
    content: null,
    faviconUrl: null,
    thumbnailAttachmentId: null,
    isFavorite: false,
    isArchived: false,
    archivedAt: null,
    isTrashed: false,
    trashedAt: null,
    version: 1,
    metadata: {},
    collections: [],
    tags: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function createMockBrowserAdapter(
  options: {
    readonly tabs?: ExtensionTab[];
    readonly executeScriptImpl?: ExtensionBrowserAdapter["scripting"]["executeScript"];
  } = {},
) {
  const storageLocal = createInMemoryStorageArea();
  const createdMenus: ContextMenuCreateProperties[] = [];
  const badgeUpdates: Array<{
    readonly type: "text" | "color";
    readonly value: string;
    readonly tabId?: number;
  }> = [];
  const openedPopups: number[] = [];

  const installedListeners: Array<(details: { readonly reason?: string }) => void> = [];
  const startupListeners: Array<() => void> = [];
  const menuClickListeners: Array<(info: ContextMenuClickInfo, tab?: ExtensionTab) => void> = [];
  const messageListeners: Array<
    (
      message: unknown,
      sender: Record<string, unknown>,
      sendResponse: (response?: unknown) => void,
    ) => boolean | void | Promise<unknown>
  > = [];
  const commandListeners: Array<(command: string, tab?: ExtensionTab) => void> = [];

  const adapter: ExtensionBrowserAdapter = {
    storageLocal,
    tabs: {
      async query() {
        return options.tabs ?? [];
      },
      async create(props) {
        return { id: 99, url: props.url, active: props.active ?? true };
      },
    },
    scripting: {
      executeScript: options.executeScriptImpl ?? (async () => [{ result: undefined }] as never),
    },
    contextMenus: {
      async removeAll() {
        createdMenus.length = 0;
      },
      async create(props) {
        createdMenus.push(props);
      },
      onClicked: {
        addListener(fn) {
          menuClickListeners.push(fn);
        },
      },
    },
    permissions: {
      async contains() {
        return true;
      },
      async request() {
        return true;
      },
    },
    runtime: {
      onInstalled: {
        addListener(fn) {
          installedListeners.push(fn);
        },
      },
      onStartup: {
        addListener(fn) {
          startupListeners.push(fn);
        },
      },
      onMessage: {
        addListener(fn) {
          messageListeners.push(fn as never);
        },
      },
      async sendMessage() {
        return { ok: true };
      },
      async openOptionsPage() {
        return;
      },
      getURL(p) {
        return `chrome-extension://test/${p}`;
      },
    },
    action: {
      async setBadgeText(details) {
        badgeUpdates.push({ type: "text", value: details.text, tabId: details.tabId });
      },
      async setBadgeBackgroundColor(details) {
        badgeUpdates.push({ type: "color", value: details.color, tabId: details.tabId });
      },
      async openPopup() {
        openedPopups.push(Date.now());
      },
    },
    commands: {
      onCommand: {
        addListener(fn) {
          commandListeners.push(fn);
        },
      },
    },
  };

  return {
    adapter,
    storageLocal,
    createdMenus,
    badgeUpdates,
    openedPopups,
    installedListeners,
    menuClickListeners,
    messageListeners,
    commandListeners,
  };
}

describe("Extension config validation, origin patterns & secret redaction", () => {
  it("normalizes valid server URLs and validates rv_ Personal Access Tokens", () => {
    const resolved = validateExtensionConfig({
      serverUrl: "https://vault.example.com///",
      apiToken: `  ${TEST_TOKEN}  `,
    });

    expect(resolved.serverUrl).toBe("https://vault.example.com");
    expect(resolved.apiToken).toBe(TEST_TOKEN);
    expect(resolved.timeoutMs).toBe(15_000);
    expect(normalizeServerOriginPattern("https://vault.example.com/subpath/")).toBe(
      "https://vault.example.com/*",
    );
    expect(normalizeServerOriginPattern("https://vault.example.com:8443/subpath/")).toBe(
      "https://vault.example.com/*",
    );
    expect(normalizeServerOriginPattern("http://localhost:3000/")).toBe("http://localhost/*");
    expect(normalizeServerOriginPattern("http://127.0.0.1:3000")).toBe("http://127.0.0.1/*");
    expect(normalizeServerOriginPattern("http://[::1]:3000")).toBe("http://[::1]/*");
  });

  it("rejects non-HTTP(S) URLs, embedded credentials, query/hash, and invalid tokens", () => {
    expect(() =>
      validateExtensionConfig({
        serverUrl: "javascript:alert(1)",
        apiToken: TEST_TOKEN,
      }),
    ).toThrow(/http:\/\/ or https:\/\//i);

    expect(() =>
      validateExtensionConfig({
        serverUrl: "https://user:pass@vault.example.com",
        apiToken: TEST_TOKEN,
      }),
    ).toThrow(/embedded username or password/i);

    expect(() =>
      validateExtensionConfig({
        serverUrl: "https://vault.example.com?token=1",
        apiToken: TEST_TOKEN,
      }),
    ).toThrow(/query parameters or hash/i);

    expect(() =>
      validateExtensionConfig({
        serverUrl: TEST_SERVER_URL,
        apiToken: "not_a_pat_token_value",
      }),
    ).toThrow(/rv_/);

    expect(() =>
      validateExtensionConfig({
        serverUrl: TEST_SERVER_URL,
        apiToken: "rv_short",
      }),
    ).toThrow(/at least 16/i);

    expect(() =>
      validateExtensionConfig({
        serverUrl: TEST_SERVER_URL,
        apiToken: "rv_live_has whitespace_1234",
      }),
    ).toThrow(/whitespace/i);
  });

  it("redacts rv_ tokens and exact secrets from strings", () => {
    const text = `Auth failed for ${TEST_TOKEN} and secondary rv_dev_secret999`;
    const redacted = redactExtensionSecret(text, TEST_TOKEN);
    expect(redacted).not.toContain(TEST_TOKEN);
    expect(redacted).not.toContain("rv_dev_secret999");
    expect(redacted).toBe("Auth failed for [REDACTED] and secondary [REDACTED]");
  });
});

describe("Device-local storage invariants (zero passwords + disconnect wipe)", () => {
  it("persists config in storage.local, rejects any password key, and wipes everything on disconnect", async () => {
    const storage = createInMemoryStorageArea();

    // Strictly reject any attempt to pass a password key into saveExtensionConfig
    await expect(
      saveExtensionConfig(storage, {
        serverUrl: TEST_SERVER_URL,
        apiToken: TEST_TOKEN,
        password: "super-secret-password",
      } as never),
    ).rejects.toThrow(/never accepts or stores user passwords/i);
    expect(storage.snapshot()).toEqual({});

    const saved = await saveExtensionConfig(storage, {
      serverUrl: `${TEST_SERVER_URL}/`,
      apiToken: TEST_TOKEN,
      workspaceId: TEST_WORKSPACE_ID,
      workspaceName: "Main Vault",
      userEmail: "alice@example.com",
      tokenScopes: ["resources:read", "resources:write"],
    });

    expect(saved.serverUrl).toBe(TEST_SERVER_URL);
    expect(saved.apiToken).toBe(TEST_TOKEN);
    expect(saved.workspaceId).toBe(TEST_WORKSPACE_ID);
    expect(saved.userEmail).toBe("alice@example.com");

    await updateExtensionSyncCache(storage, {
      lastSyncSeq: 42,
      lastSyncedAt: "2026-02-01T10:00:00.000Z",
      cachedCollections: [makeCollection()],
      cachedTags: [makeTag()],
    });

    await savePendingDraft(storage, {
      mode: "selection",
      title: "Note: Draft",
      url: "https://example.com",
      description: "Excerpt",
      notes: "> Excerpt",
      selectedText: "Excerpt",
      resourceTypeSlug: "note",
      capturedAt: "2026-02-01T10:05:00.000Z",
    });

    // Even if storage is externally corrupted with a `password` key, loadExtensionState strips it
    const raw = storage.snapshot();
    const stateObj = raw[EXTENSION_STORAGE_KEY] as Record<string, unknown>;
    await storage.set({
      [EXTENSION_STORAGE_KEY]: { ...stateObj, password: "leaked-password" },
    });
    const loaded = await loadExtensionState(storage);
    expect("password" in loaded).toBe(false);
    expect(loaded.cachedCollections).toHaveLength(1);
    expect(loaded.cachedTags).toHaveLength(1);
    expect(loaded.lastSyncSeq).toBe(42);

    // consumePendingDraft returns and clears atomically
    const consumed = await consumePendingDraft(storage);
    expect(consumed?.title).toBe("Note: Draft");
    expect(await consumePendingDraft(storage)).toBeNull();

    // Disconnect wipes token, identity, sync cursor, cached metadata, and preserves serverUrl
    const cleared = await clearExtensionAuth(storage, { keepServerUrl: true });
    expect(cleared.serverUrl).toBe(TEST_SERVER_URL);
    expect(cleared.apiToken).toBeNull();
    expect(cleared.workspaceId).toBeNull();
    expect(cleared.workspaceName).toBeNull();
    expect(cleared.userEmail).toBeNull();
    expect(cleared.tokenScopes).toBeNull();
    expect(cleared.lastSyncSeq).toBeNull();
    expect(cleared.lastSyncedAt).toBeNull();
    expect(cleared.cachedCollections).toEqual([]);
    expect(cleared.cachedTags).toEqual([]);
    expect(cleared.pendingDraft).toBeNull();
  });

  it("resets sync cursor and cache when switching to a different workspace or server", async () => {
    const storage = createInMemoryStorageArea();
    await saveExtensionConfig(storage, {
      serverUrl: TEST_SERVER_URL,
      apiToken: TEST_TOKEN,
      workspaceId: TEST_WORKSPACE_ID,
      workspaceName: "Workspace A",
    });
    await updateExtensionSyncCache(storage, {
      lastSyncSeq: 12,
      lastSyncedAt: "2026-02-01T10:00:00.000Z",
      cachedCollections: [makeCollection()],
      cachedTags: [makeTag()],
    });

    const switched = await saveExtensionConfig(storage, {
      serverUrl: TEST_SERVER_URL,
      apiToken: TEST_TOKEN,
      workspaceId: "01955555-5555-7555-8555-666666666666",
      workspaceName: "Workspace B",
    });

    expect(switched.lastSyncSeq).toBeNull();
    expect(switched.cachedCollections).toEqual([]);
    expect(switched.cachedTags).toEqual([]);
  });
});

describe("ExtensionApiClient HTTP protocol, headers & error handling", () => {
  it("sends Bearer token, X-RV-Client: extension headers, and credentials: omit on API endpoints", async () => {
    const capturedRequests: Array<{
      url: string;
      method: string;
      headers: Headers;
      credentials?: RequestCredentials;
      body?: string;
    }> = [];

    const mockFetch: typeof globalThis.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const headers = new Headers(init?.headers);
      capturedRequests.push({
        url,
        method: init?.method ?? "GET",
        headers,
        credentials: init?.credentials,
        body: typeof init?.body === "string" ? init.body : undefined,
      });

      if (url.endsWith("/api/v1/me")) {
        const profile: CurrentActorProfileDto = {
          userId: "user-1",
          email: "alice@example.com",
          authMethod: "api_token",
          channel: "extension",
          apiTokenId: "tok-1",
          tokenWorkspaceId: TEST_WORKSPACE_ID,
          tokenScopes: ["resources:read", "resources:write"],
          workspaces: [
            {
              id: TEST_WORKSPACE_ID,
              name: "Personal",
              slug: "personal",
              type: "personal",
              role: "owner",
            },
          ],
        };
        return makeJsonResponse({ data: profile });
      }

      if (url.includes("/resources") && (init?.method ?? "GET") === "POST") {
        return makeJsonResponse({ data: makeResource({ title: "Saved Page" }) }, 201);
      }

      return makeJsonResponse({ data: [] });
    };

    const client = new ExtensionApiClient({
      serverUrl: TEST_SERVER_URL,
      apiToken: TEST_TOKEN,
      fetch: mockFetch,
    });

    const me = await client.getMe();
    expect(me.channel).toBe("extension");
    expect(me.email).toBe("alice@example.com");

    const created = await client.createResource(TEST_WORKSPACE_ID, {
      title: "Saved Page",
      url: "https://docs.example.com/guide",
      resourceTypeSlug: "bookmark",
    });
    expect(created.title).toBe("Saved Page");

    expect(capturedRequests).toHaveLength(2);
    for (const req of capturedRequests) {
      expect(req.headers.get("authorization")).toBe(`Bearer ${TEST_TOKEN}`);
      expect(req.headers.get("x-rv-client")).toBe("extension");
      expect(req.headers.get("accept")).toBe("application/json");
      expect(req.credentials).toBe("omit");
    }
  });

  it("parses 401, 403, and 409 VERSION_CONFLICT errors while redacting secrets", async () => {
    const latestEntity = makeResource({ version: 3, title: "Updated Elsewhere" });

    const mockFetch: typeof globalThis.fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/api/v1/me")) {
        return makeJsonResponse(
          {
            error: {
              code: "INVALID_TOKEN",
              message: `Token ${TEST_TOKEN} is invalid or revoked.`,
              requestId: "req-401",
            },
          },
          401,
        );
      }

      if (url.endsWith("/tags")) {
        return makeJsonResponse(
          {
            error: {
              code: "FORBIDDEN",
              message: "Missing scope tags:write",
              requestId: "req-403",
            },
          },
          403,
        );
      }

      return makeJsonResponse(
        {
          error: {
            code: "VERSION_CONFLICT",
            message: "Resource was updated by another session.",
            details: {
              expectedVersion: 1,
              actualVersion: 3,
              currentEntity: latestEntity,
            },
            requestId: "req-409",
          },
        },
        409,
      );
    };

    const client = new ExtensionApiClient({
      serverUrl: TEST_SERVER_URL,
      apiToken: TEST_TOKEN,
      fetch: mockFetch,
    });

    await expect(client.getMe()).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(ExtensionApiError);
      const apiErr = err as ExtensionApiError;
      expect(apiErr.statusCode).toBe(401);
      expect(apiErr.isUnauthorized).toBe(true);
      expect(apiErr.message).not.toContain(TEST_TOKEN);
      expect(apiErr.message).toContain("[REDACTED]");
      return true;
    });

    await expect(
      client.createTag(TEST_WORKSPACE_ID, { name: "New", color: "blue" }),
    ).rejects.toSatisfy((err: unknown) => {
      const apiErr = err as ExtensionApiError;
      expect(apiErr.statusCode).toBe(403);
      expect(apiErr.isForbidden).toBe(true);
      return true;
    });

    await expect(
      client.updateResource(TEST_WORKSPACE_ID, latestEntity.id, {
        expectedVersion: 1,
        title: "Stale Edit",
      }),
    ).rejects.toSatisfy((err: unknown) => {
      const apiErr = err as ExtensionApiError;
      expect(apiErr.statusCode).toBe(409);
      expect(apiErr.code).toBe("VERSION_CONFLICT");
      expect(apiErr.isVersionConflict).toBe(true);
      const conflict = apiErr.getVersionConflictDetails();
      expect(conflict?.expectedVersion).toBe(1);
      expect(conflict?.actualVersion).toBe(3);
      expect(conflict?.currentEntity.title).toBe("Updated Elsewhere");
      return true;
    });
  });
});

describe("Page URL normalization, duplicate matching, selection notes & tab extraction", () => {
  it("validates capturable URLs and normalizes tracking params, host case, default ports, and trailing slashes", () => {
    expect(isCapturablePageUrl("https://example.com/docs")).toBe(true);
    expect(isCapturablePageUrl("http://localhost:3000/page")).toBe(true);
    expect(isCapturablePageUrl("chrome://extensions")).toBe(false);
    expect(isCapturablePageUrl("about:debugging")).toBe(false);
    expect(isCapturablePageUrl("edge://settings")).toBe(false);
    expect(isCapturablePageUrl("moz-extension://abc/popup.html")).toBe(false);
    expect(isCapturablePageUrl("file:///etc/hosts")).toBe(false);
    expect(isCapturablePageUrl("javascript:void(0)")).toBe(false);

    const a = normalizePageUrlForComparison(
      "HTTPS://WWW.Example.com:443/Guide/?b=2&utm_source=newsletter&fbclid=xyz&ref=hn&a=1#section",
    );
    const b = normalizePageUrlForComparison("https://example.com/Guide?a=1&b=2");
    expect(a).toBe("https://example.com/Guide?a=1&b=2");
    expect(a).toBe(b);
  });

  it("matches active saved resources while ignoring trashed ones", () => {
    const trashed = makeResource({
      id: "res-trashed",
      url: "https://docs.example.com/guide",
      normalizedUrl: "https://docs.example.com/guide",
      isTrashed: true,
    });
    const active = makeResource({
      id: "res-active",
      url: "https://www.docs.example.com/guide/",
      normalizedUrl: "https://docs.example.com/guide",
      isTrashed: false,
    });

    const match = findMatchingSavedResource(
      "https://docs.example.com/guide?utm_campaign=launch&gclid=123",
      [trashed, active],
    );
    expect(match?.id).toBe("res-active");

    expect(findMatchingSavedResource("https://docs.example.com/guide", [trashed])).toBeNull();
  });

  it("builds Markdown selection notes with source URL and resourceTypeSlug='note'", () => {
    const payload = buildSelectionNotePayload({
      selectedText: "First paragraph.\n\nSecond paragraph with key takeaway.",
      pageTitle: "PostgreSQL Indexing Guide",
      pageUrl: "https://pg.example.com/indexing",
    });

    expect(payload.resourceTypeSlug).toBe("note");
    expect(payload.title).toBe("Note: PostgreSQL Indexing Guide");
    expect(payload.url).toBe("https://pg.example.com/indexing");
    expect(payload.description).toContain("First paragraph.");
    expect(payload.notes).toContain("> First paragraph.");
    expect(payload.notes).toContain("> Second paragraph with key takeaway.");
    expect(payload.notes).toContain(
      "Source: [PostgreSQL Indexing Guide](https://pg.example.com/indexing)",
    );
  });

  it("extracts active tab metadata and falls back gracefully when scripting is blocked", async () => {
    const protectedAdapter = createMockBrowserAdapter({
      tabs: [
        {
          id: 7,
          title: "Chrome Web Store",
          url: "https://chromewebstore.google.com/detail/xyz",
        },
      ],
      executeScriptImpl: async () => {
        throw new Error("Cannot access contents of url");
      },
    });

    const fallback = await extractActiveTabMetadata(protectedAdapter.adapter);
    expect(fallback?.title).toBe("Chrome Web Store");
    expect(fallback?.url).toBe("https://chromewebstore.google.com/detail/xyz");
    expect(fallback?.isCapturable).toBe(true);
    expect(fallback?.selectedText).toBe("");

    const internalAdapter = createMockBrowserAdapter({
      tabs: [{ id: 8, title: "Extensions", url: "chrome://extensions" }],
      executeScriptImpl: vi.fn(),
    });
    const internalMeta = await extractActiveTabMetadata(internalAdapter.adapter);
    expect(internalMeta?.isCapturable).toBe(false);
  });
});

describe("syncExtensionWorkspace delta & resilience flows", () => {
  it("runs initial sync, incremental paginated deltas, fullResyncRequired, offline fallback, and restricted scopes", async () => {
    const storage = createInMemoryStorageArea();
    await saveExtensionConfig(storage, {
      serverUrl: TEST_SERVER_URL,
      apiToken: TEST_TOKEN,
      workspaceId: TEST_WORKSPACE_ID,
    });

    const col1 = makeCollection({ id: "col-1", name: "Docs" });
    const col2 = makeCollection({ id: "col-2", name: "Tools" });
    const tag1 = makeTag({ id: "tag-1", name: "React" });
    const tag2 = makeTag({ id: "tag-2", name: "SQL" });

    let currentCollections = [col1];
    let currentTags = [tag1];

    const syncClient = {
      getSyncState: vi.fn(async (): Promise<SyncStateDto> => ({
        workspaceId: TEST_WORKSPACE_ID,
        latestSeq: 5,
        serverTime: "2026-02-01T12:00:00.000Z",
      })),
      listCollections: vi.fn(async () => currentCollections),
      listTags: vi.fn(async () => currentTags),
      getSyncChanges: vi.fn(
        async (_wsId: string, opts?: { since?: number }): Promise<SyncChangesResponseDto> => {
          if (opts?.since === 5) {
            return {
              workspaceId: TEST_WORKSPACE_ID,
              sinceSeq: 5,
              latestSeq: 8,
              hasMore: true,
              fullResyncRequired: false,
              serverTime: "2026-02-01T12:05:00.000Z",
              changes: [
                {
                  seq: 6,
                  workspaceId: TEST_WORKSPACE_ID,
                  entityType: "collection",
                  entityId: "col-2",
                  operation: "upsert",
                  entityVersion: 1,
                  actorId: "u1",
                  occurredAt: "2026-02-01T12:04:00.000Z",
                },
              ],
              entities: { resources: [], collections: [col2], tags: [] },
            };
          }

          if (opts?.since === 6) {
            return {
              workspaceId: TEST_WORKSPACE_ID,
              sinceSeq: 6,
              latestSeq: 8,
              hasMore: false,
              fullResyncRequired: false,
              serverTime: "2026-02-01T12:06:00.000Z",
              changes: [
                {
                  seq: 8,
                  workspaceId: TEST_WORKSPACE_ID,
                  entityType: "tag",
                  entityId: "tag-2",
                  operation: "upsert",
                  entityVersion: 1,
                  actorId: "u1",
                  occurredAt: "2026-02-01T12:05:30.000Z",
                },
              ],
              entities: { resources: [], collections: [], tags: [tag2] },
            };
          }

          return {
            workspaceId: TEST_WORKSPACE_ID,
            sinceSeq: opts?.since ?? 0,
            latestSeq: 20,
            hasMore: false,
            fullResyncRequired: true,
            serverTime: "2026-02-01T13:00:00.000Z",
            changes: [],
            entities: { resources: [], collections: [], tags: [] },
          };
        },
      ),
    };

    // 1. Initial sync (lastSyncSeq === null)
    const initial = await syncExtensionWorkspace({
      client: syncClient,
      storage,
      workspaceId: TEST_WORKSPACE_ID,
    });
    expect(initial.status).toBe("synced");
    expect(initial.fullResyncPerformed).toBe(true);
    expect(initial.latestSeq).toBe(5);
    expect(initial.collections).toHaveLength(1);
    expect(initial.tags).toHaveLength(1);

    // 2. Incremental sync draining 2 pages & refreshing dirty collections + tags
    currentCollections = [col1, col2];
    currentTags = [tag1, tag2];
    const incremental = await syncExtensionWorkspace({
      client: syncClient,
      storage,
      workspaceId: TEST_WORKSPACE_ID,
    });
    expect(incremental.status).toBe("synced");
    expect(incremental.fullResyncPerformed).toBe(false);
    expect(incremental.changesApplied).toBe(2);
    expect(incremental.latestSeq).toBe(8);
    expect(incremental.collections).toHaveLength(2);
    expect(incremental.tags).toHaveLength(2);
    expect(syncClient.getSyncChanges).toHaveBeenCalledWith(TEST_WORKSPACE_ID, {
      since: 5,
      limit: 100,
      includeEntities: false,
    });

    // 3. fullResyncRequired: true falls back cleanly to full sync
    const resynced = await syncExtensionWorkspace({
      client: syncClient,
      storage,
      workspaceId: TEST_WORKSPACE_ID,
    });
    expect(resynced.status).toBe("synced");
    expect(resynced.fullResyncPerformed).toBe(true);
    expect(resynced.latestSeq).toBe(20);

    // 4. Offline error keeps cached collections/tags and does NOT advance cursor
    syncClient.getSyncChanges.mockRejectedValueOnce(
      new ExtensionApiError({ statusCode: 0, code: "NETWORK_ERROR", message: "Offline" }),
    );
    const offline = await syncExtensionWorkspace({
      client: syncClient,
      storage,
      workspaceId: TEST_WORKSPACE_ID,
    });
    expect(offline.status).toBe("offline");
    expect(offline.latestSeq).toBe(20);
    expect(offline.collections).toHaveLength(2);
    expect(offline.tags).toHaveLength(2);

    // 5. Restricted PAT (403 on collections & tags) still syncs without failing
    const restrictedStorage = createInMemoryStorageArea();
    await saveExtensionConfig(restrictedStorage, {
      serverUrl: TEST_SERVER_URL,
      apiToken: TEST_TOKEN,
      workspaceId: TEST_WORKSPACE_ID,
    });
    const restrictedClient = {
      getSyncState: async (): Promise<SyncStateDto> => ({
        workspaceId: TEST_WORKSPACE_ID,
        latestSeq: 3,
        serverTime: "2026-02-01T14:00:00.000Z",
      }),
      listCollections: async () => {
        throw new ExtensionApiError({
          statusCode: 403,
          code: "FORBIDDEN",
          message: "No collections:read",
        });
      },
      listTags: async () => {
        throw new ExtensionApiError({
          statusCode: 403,
          code: "FORBIDDEN",
          message: "No tags:read",
        });
      },
      getSyncChanges: syncClient.getSyncChanges,
    };
    const restrictedRes = await syncExtensionWorkspace({
      client: restrictedClient,
      storage: restrictedStorage,
      workspaceId: TEST_WORKSPACE_ID,
    });
    expect(restrictedRes.status).toBe("synced");
    expect(restrictedRes.latestSeq).toBe(3);
    expect(restrictedRes.collections).toEqual([]);
    expect(restrictedRes.tags).toEqual([]);
  });
});

describe("Background context menu, runtime message & keyboard command handlers", () => {
  it("registers menus, saves page/selection/link with badge feedback, and handles unauthenticated state", async () => {
    const env = createMockBrowserAdapter({
      tabs: [{ id: 12, title: "MDN Docs", url: "https://developer.mozilla.org/en-US/" }],
      executeScriptImpl: async () =>
        [
          {
            result: {
              title: "MDN Docs",
              url: "https://developer.mozilla.org/en-US/",
              description: "Web docs",
              selectedText: "Highlighted MDN excerpt",
            },
          },
        ] as never,
    });

    const createdPayloads: unknown[] = [];
    const mockFetch: typeof globalThis.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/resources") && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        createdPayloads.push(body);
        return makeJsonResponse(
          { data: makeResource({ title: body.title, url: body.url ?? null }) },
          201,
        );
      }
      if (url.endsWith("/sync/state")) {
        return makeJsonResponse({
          data: {
            workspaceId: TEST_WORKSPACE_ID,
            latestSeq: 1,
            serverTime: "2026-02-01T15:00:00.000Z",
          },
        });
      }
      if (url.includes("/sync/changes")) {
        return makeJsonResponse({
          data: {
            workspaceId: TEST_WORKSPACE_ID,
            sinceSeq: 1,
            latestSeq: 2,
            hasMore: false,
            fullResyncRequired: false,
            serverTime: "2026-02-01T15:01:00.000Z",
            changes: [],
            entities: { resources: [], collections: [], tags: [] },
          },
        });
      }
      return makeJsonResponse({ data: [] });
    };

    const controller = registerExtensionBackgroundHandlers(env.adapter, {
      fetch: mockFetch,
      badgeResetMs: 0,
    });

    await controller.setupContextMenus();
    expect(env.createdMenus.map((m) => m.id)).toEqual([
      CONTEXT_MENU_IDS.SAVE_PAGE,
      CONTEXT_MENU_IDS.SAVE_SELECTION,
      CONTEXT_MENU_IDS.SAVE_LINK,
    ]);

    // 1. Unauthenticated click flashes crimson '!' badge and stores pending draft
    const unauthResult = await controller.handleContextMenuClick(
      {
        menuItemId: CONTEXT_MENU_IDS.SAVE_SELECTION,
        selectionText: "Capture before login",
        pageUrl: "https://example.com/post",
      },
      { id: 12, title: "Example Post", url: "https://example.com/post" },
    );
    expect(unauthResult.ok).toBe(false);
    expect(unauthResult.reason).toBe("unauthenticated");
    expect(env.badgeUpdates.at(-1)).toEqual({ type: "text", value: "!", tabId: 12 });
    expect(env.badgeUpdates.at(-2)).toEqual({
      type: "color",
      value: BADGE_COLORS.ERROR,
      tabId: 12,
    });
    const draft = await consumePendingDraft(env.storageLocal);
    expect(draft?.mode).toBe("selection");
    expect(draft?.notes).toContain("> Capture before login");

    // 2. Authenticate extension state
    await saveExtensionConfig(env.storageLocal, {
      serverUrl: TEST_SERVER_URL,
      apiToken: TEST_TOKEN,
      workspaceId: TEST_WORKSPACE_ID,
      workspaceName: "Main",
    });

    // 3. Save page via context menu
    const pageSave = await controller.handleContextMenuClick(
      { menuItemId: CONTEXT_MENU_IDS.SAVE_PAGE, pageUrl: "https://example.com/article" },
      { id: 12, title: "Great Article", url: "https://example.com/article" },
    );
    expect(pageSave.ok).toBe(true);
    expect(env.badgeUpdates.at(-1)).toEqual({ type: "text", value: "✓", tabId: 12 });
    expect(env.badgeUpdates.at(-2)).toEqual({
      type: "color",
      value: BADGE_COLORS.SUCCESS,
      tabId: 12,
    });

    // 4. Save selection via context menu
    const selectionSave = await controller.handleContextMenuClick(
      {
        menuItemId: CONTEXT_MENU_IDS.SAVE_SELECTION,
        selectionText: "Key quote from the page",
        pageUrl: "https://example.com/article",
      },
      { id: 12, title: "Great Article", url: "https://example.com/article" },
    );
    expect(selectionSave.ok).toBe(true);
    expect(createdPayloads).toHaveLength(2);
    expect((createdPayloads[1] as Record<string, unknown>).resourceTypeSlug).toBe("note");
    expect((createdPayloads[1] as Record<string, unknown>).notes).toContain(
      "> Key quote from the page",
    );

    // 5. Keyboard command "save-selection" saves pending selection draft & opens popup
    const cmdDraft = await controller.handleCommand(EXTENSION_COMMANDS.SAVE_SELECTION);
    expect(cmdDraft?.mode).toBe("selection");
    expect(cmdDraft?.selectedText).toBe("Highlighted MDN excerpt");
    expect(env.openedPopups).toHaveLength(1);

    // 5b. When action.openPopup() rejects/is unavailable (e.g. Firefox gesture drop), flashes info badge
    const fallbackEnv = createMockBrowserAdapter({
      tabs: [{ id: 19, title: "MDN Docs", url: "https://developer.mozilla.org/en-US/" }],
      executeScriptImpl: async () =>
        [
          {
            result: {
              title: "MDN Docs",
              url: "https://developer.mozilla.org/en-US/",
              description: "Web docs",
              selectedText: "Fallback shortcut quote",
            },
          },
        ] as never,
    });
    fallbackEnv.adapter.action.openPopup = async () => false;
    const fallbackController = registerExtensionBackgroundHandlers(fallbackEnv.adapter, {
      fetch: mockFetch,
      badgeResetMs: 0,
    });
    const fallbackDraft = await fallbackController.handleCommand(
      EXTENSION_COMMANDS.SAVE_SELECTION,
      {
        id: 19,
        title: "MDN Docs",
        url: "https://developer.mozilla.org/en-US/",
      },
    );
    expect(fallbackDraft?.mode).toBe("selection");
    expect(fallbackEnv.badgeUpdates.at(-1)).toEqual({ type: "text", value: "●", tabId: 19 });
    expect(fallbackEnv.badgeUpdates.at(-2)).toEqual({
      type: "color",
      value: BADGE_COLORS.INFO,
      tabId: 19,
    });

    // 6. Runtime message SYNC_NOW executes sync cleanly
    const syncMsg = await controller.handleRuntimeMessage({ type: "SYNC_NOW" });
    expect(syncMsg.ok).toBe(true);
  });
});

describe("Cross-browser MV3 dist manifests, icons & static security invariants", () => {
  const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

  beforeAll(() => {
    execFileSync(process.execPath, [path.join(extensionRoot, "scripts", "build.mjs")], {
      cwd: extensionRoot,
      stdio: "pipe",
    });
  });

  for (const target of ["chrome", "firefox"] as const) {
    it(`emits valid least-privilege MV3 manifest and assets for ${target}`, () => {
      const targetDir = path.join(extensionRoot, "dist", target);
      const manifestPath = path.join(targetDir, "manifest.json");
      expect(existsSync(manifestPath)).toBe(true);

      const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
      expect(manifest.manifest_version).toBe(3);
      expect(manifest.permissions).toEqual(["activeTab", "contextMenus", "storage", "scripting"]);
      expect(manifest.optional_host_permissions).toEqual(["https://*/*", "http://*/*"]);
      expect(manifest.host_permissions).toBeUndefined();
      expect(manifest.content_security_policy).toEqual({
        extension_pages: "script-src 'self'; object-src 'none'",
      });

      const background = manifest.background as Record<string, unknown>;
      if (target === "chrome") {
        expect(background.service_worker).toBe("background.js");
      } else {
        expect(background.scripts).toEqual(["background.js"]);
        const gecko = (
          manifest.browser_specific_settings as Record<string, Record<string, unknown>>
        )?.gecko;
        expect(typeof gecko?.id).toBe("string");
      }

      for (const file of [
        "background.js",
        "popup.js",
        "popup.html",
        "popup.css",
        "options.js",
        "options.html",
        "options.css",
      ]) {
        expect(existsSync(path.join(targetDir, file))).toBe(true);
      }

      const icons = manifest.icons as Record<string, string>;
      for (const size of ["16", "32", "48", "128"]) {
        const iconPath = path.join(targetDir, icons[size]!);
        expect(existsSync(iconPath)).toBe(true);
        const bytes = readFileSync(iconPath);
        expect(Array.from(bytes.subarray(0, 8))).toEqual(PNG_SIGNATURE);
      }
    });
  }

  it("enforces zero innerHTML, zero storage.sync, zero dynamic Function/eval, and lightweight bundle size (<150 KB)", () => {
    const filesToCheck = [
      path.join(extensionRoot, "src", "lib", "browser-api.ts"),
      path.join(extensionRoot, "src", "lib", "storage.ts"),
      path.join(extensionRoot, "src", "lib", "dom.ts"),
      path.join(extensionRoot, "src", "lib", "validation.ts"),
      path.join(extensionRoot, "src", "popup", "popup.ts"),
      path.join(extensionRoot, "src", "options", "options.ts"),
      path.join(extensionRoot, "src", "background", "index.ts"),
    ];

    for (const filePath of filesToCheck) {
      const content = readFileSync(filePath, "utf8");
      const codeWithoutComments = content.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      expect(codeWithoutComments).not.toMatch(/\.innerHTML\s*=/);
      expect(codeWithoutComments).not.toMatch(/storage\??\.sync\b/);
    }

    const collectJsFiles = (dir: string): string[] => {
      const results: string[] = [];
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          results.push(...collectJsFiles(fullPath));
        } else if (entry.isFile() && entry.name.endsWith(".js")) {
          results.push(fullPath);
        }
      }
      return results;
    };

    const MAX_TARGET_JS_BYTES = 150 * 1024;
    for (const target of ["chrome", "firefox"] as const) {
      const targetDir = path.join(extensionRoot, "dist", target);
      const jsFiles = collectJsFiles(targetDir);
      expect(jsFiles.length).toBeGreaterThanOrEqual(3);

      let totalJsBytes = 0;
      for (const jsFile of jsFiles) {
        totalJsBytes += statSync(jsFile).size;
        const bundled = readFileSync(jsFile, "utf8");
        expect(bundled).not.toMatch(/\.innerHTML\s*=/);
        expect(bundled).not.toMatch(/storage\??\.sync\b/);
        expect(bundled).not.toMatch(/\bnew\s+Function\b/);
        expect(bundled).not.toMatch(/\bFunction\s*\(/);
        expect(bundled).not.toMatch(/=\s*Function\b/);
        expect(bundled).not.toMatch(/\beval\s*\(/);
      }

      expect(totalJsBytes).toBeLessThan(MAX_TARGET_JS_BYTES);
    }
  });
});
