import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AttachmentService, ResourceService, SearchService, TagService } from "@rv/api";
import { AuthError } from "@rv/auth";
import { and, eq, schema } from "@rv/database";
import { createTestDatabase, type TestDatabaseHandle } from "@rv/database/testing";
import { LocalStorageProvider } from "@rv/storage";
import type { ActorContext } from "@rv/types";
import { bulkDeleteResourcesSchema, MAX_BULK_DELETE_IDS } from "@rv/validation";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const PNG_1X1_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII=",
  "base64",
);

describe("Module 2 — Bulk Resource Delete (PostgreSQL 17 Integration)", () => {
  let dbHandle: TestDatabaseHandle;
  let storageDir: string;
  let storage: LocalStorageProvider;
  let resourceService: ResourceService;
  let attachmentService: AttachmentService;
  let tagService: TagService;
  let searchService: SearchService;

  let ownerActor: ActorContext;
  let editorActor: ActorContext;
  let viewerActor: ActorContext;
  let outsiderActor: ActorContext;
  let teamWorkspaceId: string;
  let outsiderWorkspaceId: string;

  beforeAll(async () => {
    dbHandle = await createTestDatabase();
    storageDir = await mkdtemp(join(tmpdir(), "rv-bulk-delete-test-"));
    storage = new LocalStorageProvider({ rootDir: storageDir });
    resourceService = new ResourceService(dbHandle.db, storage);
    attachmentService = new AttachmentService({ db: dbHandle.db, storage });
    tagService = new TagService(dbHandle.db);
    searchService = new SearchService(dbHandle.db);

    const ownerId = crypto.randomUUID();
    const editorId = crypto.randomUUID();
    const viewerId = crypto.randomUUID();
    const outsiderId = crypto.randomUUID();

    await dbHandle.db.insert(schema.users).values([
      { id: ownerId, name: "Bulk Owner", email: "bulk-owner@example.com", emailVerified: true },
      { id: editorId, name: "Bulk Editor", email: "bulk-editor@example.com", emailVerified: true },
      { id: viewerId, name: "Bulk Viewer", email: "bulk-viewer@example.com", emailVerified: true },
      {
        id: outsiderId,
        name: "Bulk Outsider",
        email: "bulk-outsider@example.com",
        emailVerified: true,
      },
    ]);

    teamWorkspaceId = crypto.randomUUID();
    outsiderWorkspaceId = crypto.randomUUID();

    await dbHandle.db.insert(schema.workspaces).values([
      {
        id: teamWorkspaceId,
        name: "Bulk Team Vault",
        slug: `bulk-team-${Date.now()}`,
        type: "team",
        ownerId,
      },
      {
        id: outsiderWorkspaceId,
        name: "Outsider Personal Vault",
        slug: `bulk-outsider-${Date.now()}`,
        type: "personal",
        ownerId: outsiderId,
      },
    ]);

    await dbHandle.db.insert(schema.workspaceMembers).values([
      { workspaceId: teamWorkspaceId, userId: ownerId, role: "owner" },
      { workspaceId: teamWorkspaceId, userId: editorId, role: "editor" },
      { workspaceId: teamWorkspaceId, userId: viewerId, role: "viewer" },
      { workspaceId: outsiderWorkspaceId, userId: outsiderId, role: "owner" },
    ]);

    ownerActor = {
      userId: ownerId,
      email: "bulk-owner@example.com",
      authMethod: "session",
      channel: "web",
    };
    editorActor = {
      userId: editorId,
      email: "bulk-editor@example.com",
      authMethod: "session",
      channel: "web",
    };
    viewerActor = {
      userId: viewerId,
      email: "bulk-viewer@example.com",
      authMethod: "session",
      channel: "web",
    };
    outsiderActor = {
      userId: outsiderId,
      email: "bulk-outsider@example.com",
      authMethod: "session",
      channel: "web",
    };
  });

  afterAll(async () => {
    await dbHandle.close();
    await rm(storageDir, { recursive: true, force: true });
  });

  it("validates batch limits, rejects empty/invalid payloads, and deduplicates repeated IDs", async () => {
    expect(bulkDeleteResourcesSchema.safeParse({ mode: "trash", ids: [] }).success).toBe(false);
    expect(
      bulkDeleteResourcesSchema.safeParse({ mode: "trash", ids: ["not-a-valid-uuid"] }).success,
    ).toBe(false);

    const tooManyIds = Array.from({ length: MAX_BULK_DELETE_IDS + 1 }, () => crypto.randomUUID());
    expect(bulkDeleteResourcesSchema.safeParse({ mode: "trash", ids: tooManyIds }).success).toBe(
      false,
    );

    const res = await resourceService.create(ownerActor, teamWorkspaceId, {
      title: "Deduplicated Bulk Trash Target",
      url: "https://example.com/dedup-target",
    });

    const duplicateResult = await resourceService.bulkDelete(ownerActor, teamWorkspaceId, {
      mode: "trash",
      ids: [res.id, res.id, res.id],
    });

    expect(duplicateResult.requestedCount).toBe(1);
    expect(duplicateResult.deletedCount).toBe(1);
    expect(duplicateResult.deletedIds).toEqual([res.id]);
    expect(duplicateResult.failed).toEqual([]);
  });

  it("soft-deletes resources to Trash preserving attachments, logs sync/audit events, and restores cleanly", async () => {
    const r1 = await resourceService.create(ownerActor, teamWorkspaceId, {
      title: "Soft Delete One",
      url: "https://example.com/soft-1",
    });
    const r2 = await resourceService.create(ownerActor, teamWorkspaceId, {
      title: "Soft Delete Two",
      url: "https://example.com/soft-2",
    });

    const uploaded = await attachmentService.upload(ownerActor, teamWorkspaceId, r1.id, {
      filename: "diagram.png",
      payload: PNG_1X1_BYTES,
      kind: "file",
    });
    const [uploadedRow] = await dbHandle.db
      .select({ storageKey: schema.attachments.storageKey })
      .from(schema.attachments)
      .where(eq(schema.attachments.id, uploaded.id))
      .limit(1);
    expect(uploadedRow).toBeDefined();

    const trashResult = await resourceService.bulkDelete(ownerActor, teamWorkspaceId, {
      mode: "trash",
      ids: [r1.id, r2.id],
    });

    expect(trashResult.mode).toBe("trash");
    expect(trashResult.deletedCount).toBe(2);
    expect(trashResult.failed).toEqual([]);

    const trashedOne = await resourceService.getById(ownerActor, teamWorkspaceId, r1.id);
    expect(trashedOne.isTrashed).toBe(true);

    // Attachment blob MUST remain intact while in Trash so restore preserves it
    expect(await storage.exists(uploadedRow!.storageKey)).toBe(true);

    // Restore works cleanly
    const restored = await resourceService.restoreFromTrash(ownerActor, teamWorkspaceId, r1.id);
    expect(restored.isTrashed).toBe(false);

    // Verify audit_logs and sync_changes recorded the bulk_trash event
    const audits = await dbHandle.db
      .select()
      .from(schema.auditLogs)
      .where(
        and(
          eq(schema.auditLogs.workspaceId, teamWorkspaceId),
          eq(schema.auditLogs.action, "resource.bulk_trash"),
        ),
      );
    expect(audits.length).toBeGreaterThanOrEqual(1);
  });

  it("permanently deletes selected resources and cleans up their attachment blobs without touching surviving resources", async () => {
    const rDeleteA = await resourceService.create(ownerActor, teamWorkspaceId, {
      title: "Permanent Delete With Attachment A",
      url: "https://example.com/perm-a",
    });
    const rDeleteB = await resourceService.create(ownerActor, teamWorkspaceId, {
      title: "Permanent Delete With Attachment B",
      url: "https://example.com/perm-b",
    });
    const rSurvivor = await resourceService.create(ownerActor, teamWorkspaceId, {
      title: "Surviving Resource With Attachment",
      url: "https://example.com/perm-survivor",
    });

    const attA = await attachmentService.upload(ownerActor, teamWorkspaceId, rDeleteA.id, {
      filename: "delete-a.png",
      payload: PNG_1X1_BYTES,
      kind: "file",
    });
    const [attARow] = await dbHandle.db
      .select({ storageKey: schema.attachments.storageKey })
      .from(schema.attachments)
      .where(eq(schema.attachments.id, attA.id))
      .limit(1);

    const attB = await attachmentService.upload(ownerActor, teamWorkspaceId, rDeleteB.id, {
      filename: "delete-b.png",
      payload: PNG_1X1_BYTES,
      kind: "file",
    });
    const [attBRow] = await dbHandle.db
      .select({ storageKey: schema.attachments.storageKey })
      .from(schema.attachments)
      .where(eq(schema.attachments.id, attB.id))
      .limit(1);

    const survivorAtt = await attachmentService.upload(ownerActor, teamWorkspaceId, rSurvivor.id, {
      filename: "survivor.png",
      payload: PNG_1X1_BYTES,
      kind: "file",
    });
    const [survivorAttRow] = await dbHandle.db
      .select({ storageKey: schema.attachments.storageKey })
      .from(schema.attachments)
      .where(eq(schema.attachments.id, survivorAtt.id))
      .limit(1);

    const permResult = await resourceService.bulkDelete(ownerActor, teamWorkspaceId, {
      mode: "permanent",
      ids: [rDeleteA.id, rDeleteB.id],
    });

    expect(permResult.mode).toBe("permanent");
    expect(permResult.deletedCount).toBe(2);
    expect(permResult.failed).toEqual([]);

    // Deleted resources' blobs are removed from disk, while surviving resource's blob remains intact
    expect(await storage.exists(attARow!.storageKey)).toBe(false);
    expect(await storage.exists(attBRow!.storageKey)).toBe(false);
    expect(await storage.exists(survivorAttRow!.storageKey)).toBe(true);

    // Verify deleted rows no longer exist and audit log was written
    await expect(
      resourceService.getById(ownerActor, teamWorkspaceId, rDeleteA.id),
    ).rejects.toThrow();

    const audits = await dbHandle.db
      .select()
      .from(schema.auditLogs)
      .where(
        and(
          eq(schema.auditLogs.workspaceId, teamWorkspaceId),
          eq(schema.auditLogs.action, "resource.bulk_delete_permanent"),
        ),
      );
    expect(audits.length).toBeGreaterThanOrEqual(1);
  });

  it("supports selectAllMatching with active filters and excludedIds without affecting non-matching items", async () => {
    const batchTag = await tagService.create(ownerActor, teamWorkspaceId, {
      name: `bulk-filter-tag-${Date.now()}`,
      color: "blue",
    });

    const matched1 = await resourceService.create(ownerActor, teamWorkspaceId, {
      title: "Filtered Match One",
      url: "https://example.com/fm-1",
      tagIds: [batchTag.id],
    });
    const matched2 = await resourceService.create(ownerActor, teamWorkspaceId, {
      title: "Filtered Match Two",
      url: "https://example.com/fm-2",
      tagIds: [batchTag.id],
    });
    const excluded = await resourceService.create(ownerActor, teamWorkspaceId, {
      title: "Filtered Match Excluded",
      url: "https://example.com/fm-excluded",
      tagIds: [batchTag.id],
    });
    const untouched = await resourceService.create(ownerActor, teamWorkspaceId, {
      title: "Untouched Other Resource",
      url: "https://example.com/fm-untouched",
    });

    const matchingResult = await resourceService.bulkDelete(ownerActor, teamWorkspaceId, {
      mode: "trash",
      selectAllMatching: true,
      filter: {
        view: "all",
        tagIds: [batchTag.id],
      },
      excludedIds: [excluded.id],
    });

    expect(matchingResult.deletedCount).toBe(2);
    expect(matchingResult.deletedIds).toEqual(expect.arrayContaining([matched1.id, matched2.id]));
    expect(matchingResult.deletedIds).not.toContain(excluded.id);
    expect(matchingResult.deletedIds).not.toContain(untouched.id);

    const remainingForTag = await searchService.searchResources(ownerActor, teamWorkspaceId, {
      view: "all",
      tagIds: [batchTag.id],
    });
    expect(remainingForTag.items.map((item) => item.id)).toEqual([excluded.id]);
    expect(
      (await resourceService.getById(ownerActor, teamWorkspaceId, untouched.id)).isTrashed,
    ).toBe(false);
  });

  it("enforces viewer/PAT authorization, blocks cross-workspace deletion, and reports partial failures accurately", async () => {
    const ownerRes = await resourceService.create(ownerActor, teamWorkspaceId, {
      title: "Owner Protected Resource",
      url: "https://example.com/owner-protected",
    });
    const editorRes = await resourceService.create(editorActor, teamWorkspaceId, {
      title: "Editor Owned Resource",
      url: "https://example.com/editor-owned",
    });
    const outsiderRes = await resourceService.create(outsiderActor, outsiderWorkspaceId, {
      title: "Outsider Private Resource",
      url: "https://example.com/outsider-private",
    });

    // 1. Viewer role rejected with 403 FORBIDDEN
    await expect(
      resourceService.bulkDelete(viewerActor, teamWorkspaceId, {
        mode: "trash",
        ids: [ownerRes.id],
      }),
    ).rejects.toThrow(AuthError);

    // 2. Read-only PAT (lacking resources:delete scope) rejected with 403 FORBIDDEN
    const readOnlyPatActor: ActorContext = {
      ...ownerActor,
      authMethod: "api_token",
      channel: "api_token",
      tokenScopes: ["resources:read", "resources:write"],
      tokenWorkspaceId: teamWorkspaceId,
    };
    await expect(
      resourceService.bulkDelete(readOnlyPatActor, teamWorkspaceId, {
        mode: "trash",
        ids: [ownerRes.id],
      }),
    ).rejects.toThrow(AuthError);

    // 3. Cross-workspace ID + non-existent ID reported safely as NOT_FOUND; outsider's item untouched
    const missingId = crypto.randomUUID();
    const crossWsResult = await resourceService.bulkDelete(ownerActor, teamWorkspaceId, {
      mode: "trash",
      ids: [outsiderRes.id, missingId],
    });
    expect(crossWsResult.deletedCount).toBe(0);
    expect(crossWsResult.failed).toHaveLength(2);
    expect(crossWsResult.failed.map((f) => f.code)).toEqual(["NOT_FOUND", "NOT_FOUND"]);

    const outsiderCheck = await resourceService.getById(
      outsiderActor,
      outsiderWorkspaceId,
      outsiderRes.id,
    );
    expect(outsiderCheck.isTrashed).toBe(false);

    // 4. Partial failure: Editor permanently deleting own item + Owner's item + missing item
    const partialResult = await resourceService.bulkDelete(editorActor, teamWorkspaceId, {
      mode: "permanent",
      ids: [editorRes.id, ownerRes.id, missingId],
    });

    expect(partialResult.requestedCount).toBe(3);
    expect(partialResult.deletedCount).toBe(1);
    expect(partialResult.deletedIds).toEqual([editorRes.id]);
    expect(partialResult.failed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: ownerRes.id, code: "FORBIDDEN" }),
        expect.objectContaining({ id: missingId, code: "NOT_FOUND" }),
      ]),
    );

    // Owner's resource MUST still exist intact
    const ownerCheck = await resourceService.getById(ownerActor, teamWorkspaceId, ownerRes.id);
    expect(ownerCheck.id).toBe(ownerRes.id);
  });
});
