import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  ApiServiceError,
  CollectionService,
  getHealthReport,
  ResourceService,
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
import { eq, schema } from "@rv/database";
import { createTestDatabase, type TestDatabaseHandle } from "@rv/database/testing";
import { LocalStorageProvider } from "@rv/storage";
import type { ActorContext } from "@rv/types";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const BASE_URL = "http://localhost:3000";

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

async function registerAndLogin(
  auth: AuthInstance,
  handle: TestDatabaseHandle,
  name: string,
  email: string,
): Promise<{ actor: ActorContext; workspaceId: string }> {
  const reg = await auth.handler(
    new Request(`${BASE_URL}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE_URL },
      body: JSON.stringify({ name, email, password: "SyncPassword123!" }),
    }),
  );
  expect(reg.status).toBe(200);

  const login = await auth.handler(
    new Request(`${BASE_URL}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE_URL },
      body: JSON.stringify({ email, password: "SyncPassword123!" }),
    }),
  );
  expect(login.status).toBe(200);
  const cookie = extractCookieHeader(login);
  const actor = await requireActorFromHeaders(new Headers({ cookie }), { auth, db: handle.db });
  const wsList = await new WorkspaceService(handle.db).listForActor(actor);
  return { actor, workspaceId: wsList[0]!.id };
}

describe("Authenticated server-authoritative sync, conflict protection, and storage health", () => {
  let handle: TestDatabaseHandle;
  let auth: AuthInstance;
  let tempStorageDir: string;

  beforeAll(async () => {
    handle = await createTestDatabase({ seed: true });
    tempStorageDir = await mkdtemp(path.join(os.tmpdir(), "rv-sync-storage-"));
    const env = parseServerEnv({
      NODE_ENV: "test",
      APP_URL: BASE_URL,
      AUTH_SECRET: "sync-test-secret-with-at-least-32-characters-1234",
      AUTH_REQUIRE_EMAIL_VERIFICATION: "false",
      EMAIL_PROVIDER: "console",
      STORAGE_LOCAL_PATH: tempStorageDir,
    });
    auth = createAuth({
      db: handle.db,
      env,
      emailProvider: new ConsoleEmailProvider({ silent: true }),
      enableNextCookies: false,
    });
  });

  afterAll(async () => {
    await handle.close();
    await rm(tempStorageDir, { recursive: true, force: true });
  });

  it("streams incremental deltas with hydrated entities, pagination, tombstones, and fullResyncRequired", async () => {
    const userA = await registerAndLogin(auth, handle, "Sync Alice", "sync-alice@example.com");
    const syncService = new SyncService(handle.db);
    const resourceService = new ResourceService(handle.db);
    const collectionService = new CollectionService(handle.db);
    const tagService = new TagService(handle.db);

    const initialState = await syncService.getSyncState(userA.actor, userA.workspaceId);
    expect(initialState.workspaceId).toBe(userA.workspaceId);
    expect(initialState.latestSeq).toBe(0);

    // Device A creates a collection, a tag, and two resources, then permanently deletes one
    const col = await collectionService.create(userA.actor, userA.workspaceId, {
      name: "Synced Collection",
      icon: "Folder",
    });
    const tag = await tagService.create(userA.actor, userA.workspaceId, {
      name: "SyncTag",
      color: "blue",
    });
    const r1 = await resourceService.create(userA.actor, userA.workspaceId, {
      title: "Resource Alpha",
      url: "https://example.org/alpha",
      resourceTypeSlug: "bookmark",
      collectionIds: [col.id],
      tagIds: [tag.id],
    });
    const r2 = await resourceService.create(userA.actor, userA.workspaceId, {
      title: "Resource Ephemeral",
      resourceTypeSlug: "note",
    });
    await resourceService.moveToTrash(userA.actor, userA.workspaceId, r2.id);
    await resourceService.deletePermanently(userA.actor, userA.workspaceId, r2.id);

    // Device B paginates with limit=2 and catches up completely
    const page1 = await syncService.getChanges(userA.actor, userA.workspaceId, {
      since: initialState.latestSeq,
      limit: 2,
    });
    expect(page1.fullResyncRequired).toBe(false);
    expect(page1.hasMore).toBe(true);
    expect(page1.changes).toHaveLength(2);

    const cursor1 = page1.changes[page1.changes.length - 1]!.seq;
    const page2 = await syncService.getChanges(userA.actor, userA.workspaceId, {
      since: cursor1,
      limit: 50,
    });
    expect(page2.hasMore).toBe(false);
    expect(page2.fullResyncRequired).toBe(false);
    expect(page2.entities.resources.map((r) => r.id)).toContain(r1.id);
    // Permanently deleted resource appears as tombstone change and is NOT hydrated
    expect(
      page2.changes.some(
        (c) => c.entityType === "resource" && c.entityId === r2.id && c.operation === "delete",
      ),
    ).toBe(true);
    expect(page2.entities.resources.map((r) => r.id)).not.toContain(r2.id);

    // If client cursor is ahead of server (e.g., backup restore), server signals fullResyncRequired
    const afterBackupRestore = await syncService.getChanges(userA.actor, userA.workspaceId, {
      since: page2.latestSeq + 500,
    });
    expect(afterBackupRestore.fullResyncRequired).toBe(true);
    expect(afterBackupRestore.latestSeq).toBe(page2.latestSeq);

    // Pruning old sync_changes retains latestSeq and triggers fullResyncRequired for stale cursors
    await handle.db
      .update(schema.syncChanges)
      .set({ occurredAt: new Date(Date.now() - 45 * 24 * 60 * 60 * 1000) })
      .where(eq(schema.syncChanges.workspaceId, userA.workspaceId));

    const pruned = await syncService.pruneOldChanges(userA.workspaceId, 30);
    expect(pruned).toBeGreaterThan(0);

    const staleClient = await syncService.getChanges(userA.actor, userA.workspaceId, {
      since: 1,
    });
    expect(staleClient.fullResyncRequired).toBe(true);
  });

  it("never silently overwrites concurrent edits across devices and enforces strict cross-user sync isolation", async () => {
    const userA = await registerAndLogin(auth, handle, "Owner A", "sync-owner-a@example.com");
    const userB = await registerAndLogin(auth, handle, "Other B", "sync-other-b@example.com");

    const resourceService = new ResourceService(handle.db);
    const syncService = new SyncService(handle.db);
    const tokenService = new ApiTokenService(handle.db);

    const created = await resourceService.create(userA.actor, userA.workspaceId, {
      title: "Shared Spec v1",
      description: "Initial version",
      resourceTypeSlug: "note",
    });

    // Device 1 updates v1 -> v2
    const v2 = await resourceService.update(userA.actor, userA.workspaceId, created.id, {
      expectedVersion: 1,
      title: "Shared Spec v2 (Device 1)",
    });
    expect(v2.version).toBe(2);

    // Device 2 tries to save with stale expectedVersion=1 -> MUST fail with 409 carrying v2
    let conflictError: ApiServiceError | null = null;
    try {
      await resourceService.update(userA.actor, userA.workspaceId, created.id, {
        expectedVersion: 1,
        title: "Stale Device 2 Overwrite",
      });
    } catch (err) {
      if (err instanceof ApiServiceError) {
        conflictError = err;
      }
    }
    expect(conflictError).not.toBeNull();
    expect(conflictError!.statusCode).toBe(409);
    expect(conflictError!.code).toBe("VERSION_CONFLICT");
    expect(
      (conflictError!.details as { actualVersion: number; currentEntity: { title: string } })
        .actualVersion,
    ).toBe(2);
    expect(
      (conflictError!.details as { currentEntity: { title: string } }).currentEntity.title,
    ).toBe("Shared Spec v2 (Device 1)");

    // Server record remains untouched at v2
    const stillV2 = await resourceService.getById(userA.actor, userA.workspaceId, created.id);
    expect(stillV2.title).toBe("Shared Spec v2 (Device 1)");

    // Cross-user isolation: User B cannot inspect sync state or deltas of User A
    await expect(syncService.getSyncState(userB.actor, userA.workspaceId)).rejects.toThrow(
      AuthError,
    );
    await expect(
      syncService.getChanges(userB.actor, userA.workspaceId, { since: 0 }),
    ).rejects.toThrow(AuthError);

    // Also create a collection and tag in User A's workspace to verify scope-filtered sync
    await new CollectionService(handle.db).create(userA.actor, userA.workspaceId, {
      name: "Private Scope Collection",
      icon: "Folder",
    });
    await new TagService(handle.db).create(userA.actor, userA.workspaceId, {
      name: "PrivateScopeTag",
      color: "purple",
    });

    // Scoped PAT pinned to User A's workspace with ONLY resources:read can sync resources cleanly
    // without failing with 403 or leaking collection/tag changes, and can never access User B.
    const pat = await tokenService.createToken(userA.actor, {
      workspaceId: userA.workspaceId,
      name: "Device Sync CLI",
      scopes: ["resources:read"],
      channelHint: "api",
    });
    const patActor = await requireActorFromHeaders(
      new Headers({ authorization: `Bearer ${pat.token}` }),
      { auth, db: handle.db },
    );
    const patState = await syncService.getSyncState(patActor, userA.workspaceId);
    expect(patState.latestSeq).toBeGreaterThan(0);

    const patDelta = await syncService.getChanges(patActor, userA.workspaceId, {
      since: 0,
      includeEntities: true,
    });
    expect(patDelta.changes.length).toBeGreaterThan(0);
    expect(patDelta.changes.every((c) => c.entityType === "resource")).toBe(true);
    expect(patDelta.entities.resources.map((r) => r.id)).toContain(created.id);
    expect(patDelta.entities.collections).toEqual([]);
    expect(patDelta.entities.tags).toEqual([]);

    await expect(syncService.getChanges(patActor, userB.workspaceId, { since: 0 })).rejects.toThrow(
      AuthError,
    );
  });

  it("reports healthy status across app, database, and writable persistent local storage", async () => {
    const storage = new LocalStorageProvider({ rootDir: tempStorageDir });
    const report = await getHealthReport({
      checkDb: async () => ({ status: "connected", latencyMs: 1 }),
      checkStorage: () => storage.checkHealth(),
    });
    expect(report.status).toBe("ok");
    expect(report.checks.storage).toEqual({ status: "ok", provider: "local" });
  });
});
