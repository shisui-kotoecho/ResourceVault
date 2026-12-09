import { AuthError } from "@rv/auth";
import {
  and,
  checkDatabaseHealth,
  closeDatabasePool,
  eq,
  getDatabase,
  schema,
  type Database,
} from "@rv/database";
import { createTestDatabase, type TestDatabaseHandle } from "@rv/database/testing";
import type { ActorContext, VersionConflictDetails } from "@rv/types";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CollectionService } from "./collections";
import { ApiServiceError } from "./errors";
import { extractDomainFromUrl, normalizeResourceUrl, ResourceService } from "./resources";
import { SearchService } from "./search";
import { normalizeTagSlug, TagService } from "./tags";
import { WorkspaceService } from "./workspaces";

async function seedUserWithPersonalWorkspace(
  db: Database,
  email: string,
  name: string,
): Promise<{ actor: ActorContext; workspaceId: string }> {
  const [user] = await db
    .insert(schema.users)
    .values({ email, name, emailVerified: true })
    .returning();
  if (!user) throw new Error("Failed to insert test user");

  const slug = `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${user.id.slice(-8)}`;
  const [workspace] = await db
    .insert(schema.workspaces)
    .values({
      name: `${name}'s Vault`,
      slug,
      type: "personal",
      ownerId: user.id,
    })
    .returning();
  if (!workspace) throw new Error("Failed to insert test workspace");

  await db.insert(schema.workspaceMembers).values({
    workspaceId: workspace.id,
    userId: user.id,
    role: "owner",
  });

  return {
    actor: {
      userId: user.id,
      email: user.email,
      authMethod: "session",
      channel: "web",
      ipAddress: "127.0.0.1",
      userAgent: "vitest",
    },
    workspaceId: workspace.id,
  };
}

describe("@rv/api pure URL and slug helpers", () => {
  it("normalizes http/https URLs, removes tracking params, sorts query params, and extracts domain", () => {
    const normalized = normalizeResourceUrl(
      "  https://WWW.Example.com:443/docs/guide/?b=2&utm_source=twitter&a=1#intro  ",
    );
    expect(normalized).toEqual({
      url: "https://WWW.Example.com:443/docs/guide/?b=2&utm_source=twitter&a=1#intro",
      normalizedUrl: "https://example.com/docs/guide?a=1&b=2",
      domain: "example.com",
    });

    expect(extractDomainFromUrl("http://docs.github.com:80/en/rest")).toBe("docs.github.com");
    expect(normalizeResourceUrl("https://react.dev/").normalizedUrl).toBe("https://react.dev");
  });

  it("rejects unsafe or malformed URLs", () => {
    expect(() => normalizeResourceUrl("javascript:alert(1)")).toThrow(ApiServiceError);
    expect(() => normalizeResourceUrl("file:///etc/passwd")).toThrow(ApiServiceError);
    expect(() => normalizeResourceUrl("not a url")).toThrow(ApiServiceError);
  });

  it("normalizes tag slugs consistently", () => {
    expect(normalizeTagSlug("  TypeScript & React! ")).toBe("typescript-react");
    expect(() => normalizeTagSlug("!!!")).toThrow(ApiServiceError);
  });
});

describe("@rv/api modular application services (PostgreSQL / PGlite)", () => {
  let handle: TestDatabaseHandle;
  let db: Database;
  let workspaceService: WorkspaceService;
  let collectionService: CollectionService;
  let tagService: TagService;
  let resourceService: ResourceService;
  let searchService: SearchService;

  let userA: ActorContext;
  let wsA: string;
  let userB: ActorContext;
  let wsB: string;

  beforeAll(async () => {
    handle = await createTestDatabase({ seed: true });
    db = handle.db;
    workspaceService = new WorkspaceService(db);
    collectionService = new CollectionService(db);
    tagService = new TagService(db);
    resourceService = new ResourceService(db);
    searchService = new SearchService(db);

    const a = await seedUserWithPersonalWorkspace(db, "alice@example.test", "Alice");
    userA = a.actor;
    wsA = a.workspaceId;

    const b = await seedUserWithPersonalWorkspace(db, "bob@example.test", "Bob");
    userB = b.actor;
    wsB = b.workspaceId;
  });

  afterAll(async () => {
    await handle.close();
  });

  it("lists workspaces, creates team workspaces, and returns all 17 seeded resource types", async () => {
    const initial = await workspaceService.listForActor(userA);
    expect(initial).toHaveLength(1);
    expect(initial[0]?.id).toBe(wsA);
    expect(initial[0]?.type).toBe("personal");

    const team = await workspaceService.createTeamWorkspace(userA, { name: "Core Engineering" });
    expect(team.type).toBe("team");
    expect(team.role).toBe("owner");
    expect(team.slug).toBe("core-engineering");

    const types = await workspaceService.listResourceTypes(userA, wsA);
    expect(types.length).toBeGreaterThanOrEqual(17);
    expect(types.some((t) => t.slug === "github_repository")).toBe(true);
    expect(types.some((t) => t.slug === "ai_tool")).toBe(true);

    // Non-session PAT cannot create workspaces
    const patActor: ActorContext = {
      ...userA,
      authMethod: "api_token",
      channel: "mcp",
      tokenWorkspaceId: wsA,
      tokenScopes: ["resources:read", "resources:write"],
    };
    await expect(
      workspaceService.createTeamWorkspace(patActor, { name: "Blocked Team" }),
    ).rejects.toThrow(AuthError);
  });

  it("supports full CRUD for collections & tags with unique slugs and live active counts", async () => {
    const designCol = await collectionService.create(userA, wsA, {
      name: "Design Systems",
      icon: "Palette",
      color: "purple",
    });
    const childCol = await collectionService.create(userA, wsA, {
      name: "Tokens",
      parentId: designCol.id,
    });

    // Reject duplicate slug at same level
    await expect(
      collectionService.create(userA, wsA, { name: "Design Systems" }),
    ).rejects.toMatchObject({ code: "CONFLICT", statusCode: 409 });

    // Reject self-parent / descendant cycle
    await expect(
      collectionService.update(userA, wsA, designCol.id, { parentId: childCol.id }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", statusCode: 400 });

    const renamedCol = await collectionService.update(userA, wsA, designCol.id, {
      name: "UI Architecture",
      expectedVersion: designCol.version,
    });
    expect(renamedCol.name).toBe("UI Architecture");
    expect(renamedCol.version).toBe(2);

    // Optimistic conflict on collection update
    await expect(
      collectionService.update(userA, wsA, designCol.id, {
        name: "Stale Rename",
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({ code: "VERSION_CONFLICT", statusCode: 409 });

    const tsTag = await tagService.create(userA, wsA, { name: "TypeScript", color: "blue" });
    expect(tsTag.slug).toBe("typescript");

    // Normalized unique slug conflict
    await expect(
      tagService.create(userA, wsA, { name: "  typescript ", color: "cyan" }),
    ).rejects.toMatchObject({ code: "CONFLICT", statusCode: 409 });

    const reactTag = await tagService.create(userA, wsA, { name: "React", color: "cyan" });
    const updatedTag = await tagService.update(userA, wsA, reactTag.id, { color: "purple" });
    expect(updatedTag.color).toBe("purple");

    const collections = await collectionService.list(userA, wsA);
    expect(collections.map((c) => c.id)).toContain(designCol.id);

    const tags = await tagService.list(userA, wsA);
    expect(tags.map((t) => t.id)).toEqual(expect.arrayContaining([tsTag.id, reactTag.id]));

    await collectionService.delete(userA, wsA, childCol.id);
    await expect(collectionService.getById(userA, wsA, childCol.id)).rejects.toMatchObject({
      code: "NOT_FOUND",
      statusCode: 404,
    });
  });

  it("handles resource lifecycle, optimistic concurrency 409, sync_changes, and audit_logs", async () => {
    const col = await collectionService.create(userA, wsA, { name: "Backend Docs" });
    const pgTag = await tagService.create(userA, wsA, { name: "PostgreSQL", color: "blue" });
    const ftsTag = await tagService.create(userA, wsA, {
      name: "Full Text Search",
      color: "emerald",
    });

    const created = await resourceService.create(userA, wsA, {
      title: "PostgreSQL Text Search Guide",
      url: "https://www.postgresql.org/docs/17/textsearch.html?utm_source=hn",
      description: "Weighted tsvector and pg_trgm indexing reference.",
      notes: "Use websearch_to_tsquery('simple', query) for safe ranking.",
      resourceTypeSlug: "documentation",
      collectionIds: [col.id],
      tagIds: [pgTag.id, ftsTag.id],
      isFavorite: false,
      metadata: { version: "17" },
    });

    expect(created.version).toBe(1);
    expect(created.domain).toBe("postgresql.org");
    expect(created.normalizedUrl).toBe("https://postgresql.org/docs/17/textsearch.html");
    expect(created.resourceType.slug).toBe("documentation");
    expect(created.collections).toHaveLength(1);
    expect(created.tags).toHaveLength(2);
    expect(created.content).toContain("websearch_to_tsquery");

    // Active counts reflect newly created resource
    const colsAfterCreate = await collectionService.list(userA, wsA);
    expect(colsAfterCreate.find((c) => c.id === col.id)?.resourceCount).toBe(1);

    // Valid update increments version
    const updated = await resourceService.update(userA, wsA, created.id, {
      expectedVersion: 1,
      title: "PostgreSQL 17 Full-Text Search Guide",
      tagIds: [pgTag.id],
    });
    expect(updated.version).toBe(2);
    expect(updated.title).toBe("PostgreSQL 17 Full-Text Search Guide");
    expect(updated.tags).toHaveLength(1);

    // Stale expectedVersion triggers 409 VERSION_CONFLICT with currentEntity
    try {
      await resourceService.update(userA, wsA, created.id, {
        expectedVersion: 1,
        title: "Lost Update",
      });
      expect.unreachable("Expected VERSION_CONFLICT");
    } catch (error) {
      expect(error).toBeInstanceOf(ApiServiceError);
      const apiErr = error as ApiServiceError;
      expect(apiErr.code).toBe("VERSION_CONFLICT");
      expect(apiErr.statusCode).toBe(409);
      const details = apiErr.details as VersionConflictDetails<{ version: number; title: string }>;
      expect(details.expectedVersion).toBe(1);
      expect(details.actualVersion).toBe(2);
      expect(details.currentEntity.version).toBe(2);
      expect(details.currentEntity.title).toBe("PostgreSQL 17 Full-Text Search Guide");
    }

    // Toggle favorite
    const fav = await resourceService.toggleFavorite(userA, wsA, created.id);
    expect(fav.isFavorite).toBe(true);
    expect(fav.version).toBe(3);

    // Archive & Unarchive
    const archived = await resourceService.toggleArchive(userA, wsA, created.id);
    expect(archived.isArchived).toBe(true);
    expect(archived.archivedAt).not.toBeNull();

    // Archived resource excluded from active collection count
    const colsWhileArchived = await collectionService.list(userA, wsA);
    expect(colsWhileArchived.find((c) => c.id === col.id)?.resourceCount).toBe(0);

    const unarchived = await resourceService.toggleArchive(userA, wsA, created.id, {
      isArchived: false,
    });
    expect(unarchived.isArchived).toBe(false);

    // Move to Trash & Restore
    const trashed = await resourceService.moveToTrash(userA, wsA, created.id);
    expect(trashed.isTrashed).toBe(true);
    expect(trashed.trashedAt).not.toBeNull();

    await expect(resourceService.toggleArchive(userA, wsA, created.id)).rejects.toMatchObject({
      code: "CONFLICT",
      statusCode: 409,
    });

    const restored = await resourceService.restoreFromTrash(userA, wsA, created.id);
    expect(restored.isTrashed).toBe(false);
    expect(restored.trashedAt).toBeNull();

    // Verify sync_changes & audit_logs recorded for this resource
    const syncRows = await db
      .select()
      .from(schema.syncChanges)
      .where(eq(schema.syncChanges.entityId, created.id));
    expect(syncRows.length).toBeGreaterThanOrEqual(5);

    const auditRows = await db
      .select()
      .from(schema.auditLogs)
      .where(eq(schema.auditLogs.entityId, created.id));
    expect(auditRows.map((a) => a.action)).toEqual(
      expect.arrayContaining([
        "resource.create",
        "resource.update",
        "resource.favorite",
        "resource.archive",
        "resource.trash",
        "resource.restore",
      ]),
    );

    // Permanent delete & emptyTrash
    await resourceService.moveToTrash(userA, wsA, created.id);
    const trashResult = await resourceService.emptyTrash(userA, wsA);
    expect(trashResult.deletedCount).toBe(1);
    expect(trashResult.deletedIds).toEqual([created.id]);

    await expect(resourceService.getById(userA, wsA, created.id)).rejects.toMatchObject({
      code: "NOT_FOUND",
      statusCode: 404,
    });
  });

  it("performs native PostgreSQL FTS + pg_trgm search, combinable filters, sorting, pagination, and stats", async () => {
    const teamWs = await workspaceService.createTeamWorkspace(userA, { name: "Search Lab" });
    const devCol = await collectionService.create(userA, teamWs.id, { name: "Dev Tools" });
    const tagRust = await tagService.create(userA, teamWs.id, { name: "Rust", color: "amber" });
    const tagPerf = await tagService.create(userA, teamWs.id, {
      name: "Performance",
      color: "rose",
    });

    const r1 = await resourceService.create(userA, teamWs.id, {
      title: "Alpha Drizzle ORM Repository",
      url: "https://github.com/drizzle-team/drizzle-orm",
      description: "TypeScript SQL ORM for PostgreSQL with zero dependencies.",
      resourceTypeSlug: "github_repository",
      collectionIds: [devCol.id],
      tagIds: [tagPerf.id],
      isFavorite: true,
    });
    const r2 = await resourceService.create(userA, teamWs.id, {
      title: "Beta Ripgrep Fast Search Tool",
      url: "https://github.com/BurntSushi/ripgrep",
      description: "Blazingly fast recursive grep written in Rust.",
      resourceTypeSlug: "software_tool",
      collectionIds: [devCol.id],
      tagIds: [tagRust.id, tagPerf.id],
      isFavorite: false,
    });
    const r3 = await resourceService.create(userA, teamWs.id, {
      title: "Gamma Archived Note",
      notes: "Quarterly retrospective archive",
      resourceTypeSlug: "note",
      isArchived: true,
    });
    const r4 = await resourceService.create(userA, teamWs.id, {
      title: "Delta Trashed Item",
      url: "https://example.org/old",
      resourceTypeSlug: "bookmark",
    });
    await resourceService.moveToTrash(userA, teamWs.id, r4.id);

    // FTS + relevance
    const fts = await searchService.searchResources(userA, teamWs.id, {
      q: "recursive grep",
      sort: "relevance",
    });
    expect(fts.totalCount).toBe(1);
    expect(fts.items[0]?.id).toBe(r2.id);

    // Partial trigram / ILIKE match
    const partial = await searchService.searchResources(userA, teamWs.id, {
      q: "Drizz",
    });
    expect(partial.items.map((i) => i.id)).toContain(r1.id);

    // Tag name search
    const byTagText = await searchService.searchResources(userA, teamWs.id, {
      q: "Rust",
    });
    expect(byTagText.items.map((i) => i.id)).toEqual([r2.id]);

    // Combinable filters: collection + multi-tag intersection + type + domain
    const filtered = await searchService.searchResources(userA, teamWs.id, {
      collectionId: devCol.id,
      tagIds: [tagRust.id, tagPerf.id],
      resourceTypes: ["software_tool"],
      domain: "github.com",
    });
    expect(filtered.totalCount).toBe(1);
    expect(filtered.items[0]?.id).toBe(r2.id);

    // Views: favorites, archive, trash
    const favs = await searchService.searchResources(userA, teamWs.id, { view: "favorites" });
    expect(favs.items.map((i) => i.id)).toEqual([r1.id]);

    const arch = await searchService.searchResources(userA, teamWs.id, { view: "archive" });
    expect(arch.items.map((i) => i.id)).toEqual([r3.id]);

    const trash = await searchService.searchResources(userA, teamWs.id, { view: "trash" });
    expect(trash.items.map((i) => i.id)).toEqual([r4.id]);

    // Sorting: title_asc, favorites_first, type_asc
    const byTitle = await searchService.searchResources(userA, teamWs.id, { sort: "title_asc" });
    expect(byTitle.items.map((i) => i.id)).toEqual([r1.id, r2.id]);

    const byType = await searchService.searchResources(userA, teamWs.id, { sort: "type_asc" });
    expect(byType.items.map((i) => i.resourceType.label)).toEqual([
      "GitHub Repository",
      "Software Tool",
    ]);

    // Cursor pagination
    const page1 = await searchService.searchResources(userA, teamWs.id, {
      sort: "title_asc",
      limit: 1,
    });
    expect(page1.items).toHaveLength(1);
    expect(page1.items[0]?.id).toBe(r1.id);
    expect(page1.totalCount).toBe(2);
    expect(page1.nextCursor).not.toBeNull();

    const page2 = await searchService.searchResources(userA, teamWs.id, {
      sort: "title_asc",
      limit: 1,
      cursor: page1.nextCursor ?? undefined,
    });
    expect(page2.items).toHaveLength(1);
    expect(page2.items[0]?.id).toBe(r2.id);
    expect(page2.nextCursor).toBeNull();

    // Invalid cursor rejected
    await expect(
      searchService.searchResources(userA, teamWs.id, { cursor: "not-valid-base64-cursor!" }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", statusCode: 400 });

    // Workspace stats
    const stats = await searchService.getWorkspaceStats(userA, teamWs.id);
    expect(stats).toEqual({
      totalResources: 2,
      favoritesCount: 1,
      collectionsCount: 1,
      tagsUsedCount: 2,
      archivedCount: 1,
      trashedCount: 1,
    });
  });

  it("strictly enforces multi-tenant isolation and RBAC roles (viewer/editor/owner)", async () => {
    const colA = await collectionService.create(userA, wsA, { name: "Alice Secret Collection" });
    const tagA = await tagService.create(userA, wsA, { name: "AliceSecretTag", color: "rose" });
    const resA = await resourceService.create(userA, wsA, {
      title: "Alice Private Spec",
      url: "https://private.alice.test/doc",
      collectionIds: [colA.id],
      tagIds: [tagA.id],
    });

    // User B cannot access User A's workspace directly (403 FORBIDDEN)
    await expect(searchService.searchResources(userB, wsA)).rejects.toMatchObject({
      code: "FORBIDDEN",
      statusCode: 403,
    });
    await expect(searchService.getWorkspaceStats(userB, wsA)).rejects.toMatchObject({
      code: "FORBIDDEN",
      statusCode: 403,
    });
    await expect(resourceService.getById(userB, wsA, resA.id)).rejects.toMatchObject({
      code: "FORBIDDEN",
      statusCode: 403,
    });

    // User B querying OWN workspace with User A's resource/collection/tag ID gets 404 NOT_FOUND
    await expect(resourceService.getById(userB, wsB, resA.id)).rejects.toMatchObject({
      code: "NOT_FOUND",
      statusCode: 404,
    });
    await expect(
      resourceService.update(userB, wsB, resA.id, { expectedVersion: 1, title: "Tampered" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", statusCode: 404 });
    await expect(resourceService.deletePermanently(userB, wsB, resA.id)).rejects.toMatchObject({
      code: "NOT_FOUND",
      statusCode: 404,
    });
    await expect(collectionService.getById(userB, wsB, colA.id)).rejects.toMatchObject({
      code: "NOT_FOUND",
      statusCode: 404,
    });
    await expect(tagService.getById(userB, wsB, tagA.id)).rejects.toMatchObject({
      code: "NOT_FOUND",
      statusCode: 404,
    });

    // User B cannot link User A's collection or tag into User B's workspace
    await expect(
      resourceService.create(userB, wsB, {
        title: "Cross-tenant link attempt",
        collectionIds: [colA.id],
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", statusCode: 404 });
    await expect(
      resourceService.create(userB, wsB, {
        title: "Cross-tenant tag attempt",
        tagIds: [tagA.id],
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", statusCode: 404 });

    // Team workspace RBAC: viewer cannot mutate; editor can only permanently delete own resources
    const sharedTeam = await workspaceService.createTeamWorkspace(userA, { name: "Shared RBAC" });
    await db.insert(schema.workspaceMembers).values({
      workspaceId: sharedTeam.id,
      userId: userB.userId,
      role: "viewer",
    });

    const ownerItem = await resourceService.create(userA, sharedTeam.id, {
      title: "Owner Resource",
      notes: "Owned by Alice",
    });

    // Viewer can read & search
    const viewerRead = await resourceService.getById(userB, sharedTeam.id, ownerItem.id);
    expect(viewerRead.id).toBe(ownerItem.id);

    // Viewer cannot create, edit, favorite, archive, trash, delete, or empty trash
    await expect(
      resourceService.create(userB, sharedTeam.id, { title: "Viewer Blocked" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", statusCode: 403 });
    await expect(
      resourceService.toggleFavorite(userB, sharedTeam.id, ownerItem.id),
    ).rejects.toMatchObject({ code: "FORBIDDEN", statusCode: 403 });
    await expect(
      resourceService.deletePermanently(userB, sharedTeam.id, ownerItem.id),
    ).rejects.toMatchObject({ code: "FORBIDDEN", statusCode: 403 });
    await expect(resourceService.emptyTrash(userB, sharedTeam.id)).rejects.toMatchObject({
      code: "FORBIDDEN",
      statusCode: 403,
    });

    // Scoped PAT without resources:delete cannot trash resources even with resources:write
    const writeOnlyPatActor: ActorContext = {
      ...userA,
      authMethod: "api_token",
      channel: "extension",
      tokenWorkspaceId: sharedTeam.id,
      tokenScopes: ["resources:read", "resources:write"],
    };
    await expect(
      resourceService.moveToTrash(writeOnlyPatActor, sharedTeam.id, ownerItem.id),
    ).rejects.toMatchObject({ code: "FORBIDDEN", statusCode: 403 });

    // Promote User B to editor in the shared workspace
    await db
      .update(schema.workspaceMembers)
      .set({ role: "editor" })
      .where(
        and(
          eq(schema.workspaceMembers.workspaceId, sharedTeam.id),
          eq(schema.workspaceMembers.userId, userB.userId),
        ),
      );

    const editorItem = await resourceService.create(userB, sharedTeam.id, {
      title: "Editor Own Resource",
      notes: "Owned by Bob",
    });

    // Editor cannot permanently delete Owner's resource, but CAN permanently delete own resource
    await expect(
      resourceService.deletePermanently(userB, sharedTeam.id, ownerItem.id),
    ).rejects.toMatchObject({ code: "FORBIDDEN", statusCode: 403 });

    const deletedOwn = await resourceService.deletePermanently(userB, sharedTeam.id, editorItem.id);
    expect(deletedOwn.deletedId).toBe(editorItem.id);
  });
});

describe("@rv/database embedded PGlite non-production fallback", () => {
  it("boots globalThis singleton, auto-runs migrations & seeds 17 types when DATABASE_URL is unset", async () => {
    const prevDbUrl = process.env.DATABASE_URL;
    const prevEmbedded = process.env.RV_EMBEDDED_PG;
    delete process.env.DATABASE_URL;
    process.env.RV_EMBEDDED_PG = "true";

    try {
      await closeDatabasePool();
      const db1 = getDatabase();
      const db2 = getDatabase();
      expect(db1).toBe(db2);

      const health = await checkDatabaseHealth();
      expect(health.status).toBe("connected");

      const seededTypes = await db1.select().from(schema.resourceTypes);
      expect(seededTypes.length).toBeGreaterThanOrEqual(17);
    } finally {
      await closeDatabasePool();
      if (prevDbUrl !== undefined) {
        process.env.DATABASE_URL = prevDbUrl;
      } else {
        delete process.env.DATABASE_URL;
      }
      if (prevEmbedded !== undefined) {
        process.env.RV_EMBEDDED_PG = prevEmbedded;
      } else {
        delete process.env.RV_EMBEDDED_PG;
      }
    }
  });
});
