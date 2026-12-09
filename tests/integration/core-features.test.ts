import {
  ApiServiceError,
  CollectionService,
  ImportExportService,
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
import { eq, schema } from "@rv/database";
import { createTestDatabase, type TestDatabaseHandle } from "@rv/database/testing";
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

async function postAuth(
  auth: AuthInstance,
  path: string,
  body: Record<string, unknown>,
  cookie?: string,
): Promise<Response> {
  const headers = new Headers({
    "content-type": "application/json",
    origin: BASE_URL,
  });
  if (cookie) {
    headers.set("cookie", cookie);
  }
  return auth.handler(
    new Request(`${BASE_URL}${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    }),
  );
}

interface TestUser {
  readonly actor: ActorContext;
  readonly personalWorkspaceId: string;
}

describe("Core Features PostgreSQL 17 Integration Suite", () => {
  let handle: TestDatabaseHandle;
  let auth: AuthInstance;
  let workspaceService: WorkspaceService;
  let resourceService: ResourceService;
  let collectionService: CollectionService;
  let tagService: TagService;
  let searchService: SearchService;
  let importExportService: ImportExportService;
  let tokenService: ApiTokenService;

  let userA: TestUser;
  let userB: TestUser;
  let viewerUser: TestUser;
  let editorUser: TestUser;

  async function registerUser(name: string, email: string): Promise<TestUser> {
    const signUp = await postAuth(auth, "/api/auth/sign-up/email", {
      name,
      email,
      password: "IntegrationPassword123!",
    });
    expect(signUp.status).toBe(200);

    const signIn = await postAuth(auth, "/api/auth/sign-in/email", {
      email,
      password: "IntegrationPassword123!",
    });
    expect(signIn.status).toBe(200);
    const cookie = extractCookieHeader(signIn);
    const actor = await requireActorFromHeaders(new Headers({ cookie }), {
      auth,
      db: handle.db,
    });
    const workspaces = await workspaceService.listForActor(actor);
    const personal = workspaces.find((ws) => ws.type === "personal");
    expect(personal).toBeDefined();
    return {
      actor,
      personalWorkspaceId: personal!.id,
    };
  }

  beforeAll(async () => {
    handle = await createTestDatabase({ seed: true });
    const env = parseServerEnv({
      NODE_ENV: "test",
      APP_URL: BASE_URL,
      AUTH_SECRET: "integration-test-secret-with-at-least-32-chars",
      AUTH_REQUIRE_EMAIL_VERIFICATION: "false",
      EMAIL_PROVIDER: "console",
    });
    auth = createAuth({
      db: handle.db,
      env,
      emailProvider: new ConsoleEmailProvider({ silent: true }),
      enableNextCookies: false,
    });

    workspaceService = new WorkspaceService(handle.db);
    resourceService = new ResourceService(handle.db);
    collectionService = new CollectionService(handle.db);
    tagService = new TagService(handle.db);
    searchService = new SearchService(handle.db);
    importExportService = new ImportExportService(handle.db);
    tokenService = new ApiTokenService(handle.db);

    userA = await registerUser("User Alpha", "alpha@example.com");
    userB = await registerUser("User Beta", "beta@example.com");
    viewerUser = await registerUser("Team Viewer", "viewer-team@example.com");
    editorUser = await registerUser("Team Editor", "editor-team@example.com");
  });

  afterAll(async () => {
    await handle.close();
  });

  describe("Resource Lifecycle & Optimistic Concurrency", () => {
    it("executes full CRUD, optimistic locking 409 Conflict, favorite, archive, trash, restore, delete, and empty trash", async () => {
      const wsId = userA.personalWorkspaceId;

      // 17 built-in system resource types are available
      const resourceTypes = await workspaceService.listResourceTypes(userA.actor, wsId);
      expect(resourceTypes.length).toBeGreaterThanOrEqual(17);

      // Malicious URLs rejected at Zod validation
      for (const badUrl of [
        "javascript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "file:///etc/passwd",
        "vbscript:msgbox(1)",
      ]) {
        await expect(
          resourceService.create(userA.actor, wsId, {
            title: "Malicious URL attempt",
            url: badUrl,
          }),
        ).rejects.toThrow();
      }

      // Non-URL resource (note) with custom metadata persists cleanly
      const noteRes = await resourceService.create(userA.actor, wsId, {
        title: "Architecture Scratchpad",
        description: "Local note without URL",
        notes: "Zero paid APIs, PostgreSQL 17 FTS + pg_trgm.",
        resourceTypeSlug: "note",
        metadata: { source: "integration-test", priority: "high" },
      });
      expect(noteRes.url).toBeNull();
      expect(noteRes.domain).toBeNull();
      expect(noteRes.resourceType.slug).toBe("note");
      expect(noteRes.metadata).toMatchObject({ source: "integration-test", priority: "high" });
      await resourceService.deletePermanently(userA.actor, wsId, noteRes.id);

      // Create resource with URL normalization (strips tracking params & www.)
      const created = await resourceService.create(userA.actor, wsId, {
        title: "PostgreSQL Full-Text Search Docs",
        url: "https://www.postgresql.org/docs/current/textsearch.html?utm_source=test&section=1",
        description: "Official guide to native PostgreSQL tsvector indexing.",
        notes: "Supports weighted search vectors and websearch_to_tsquery.",
        resourceTypeSlug: "documentation",
        isFavorite: false,
      });

      expect(created.version).toBe(1);
      expect(created.domain).toBe("postgresql.org");
      expect(created.normalizedUrl).toBe(
        "https://postgresql.org/docs/current/textsearch.html?section=1",
      );
      expect(created.resourceType.slug).toBe("documentation");
      expect(created.content).toContain("websearch_to_tsquery");

      // Read detail
      const fetched = await resourceService.getById(userA.actor, wsId, created.id);
      expect(fetched.id).toBe(created.id);
      expect(fetched.title).toBe("PostgreSQL Full-Text Search Docs");

      // Update with valid expectedVersion -> increments version to 2
      const updated = await resourceService.update(userA.actor, wsId, created.id, {
        title: "PostgreSQL 17 Full-Text Search Guide",
        description: "Updated guide covering pg_trgm and tsvector.",
        expectedVersion: 1,
      });
      expect(updated.version).toBe(2);
      expect(updated.title).toBe("PostgreSQL 17 Full-Text Search Guide");

      // Stale expectedVersion -> throws 409 VERSION_CONFLICT with currentEntity and does NOT overwrite
      let conflictErr: unknown;
      try {
        await resourceService.update(userA.actor, wsId, created.id, {
          title: "Stale Overwrite Attempt",
          expectedVersion: 1,
        });
      } catch (error) {
        conflictErr = error;
      }
      expect(conflictErr).toBeInstanceOf(ApiServiceError);
      const conflictApiErr = conflictErr as ApiServiceError;
      expect(conflictApiErr.code).toBe("VERSION_CONFLICT");
      expect(conflictApiErr.statusCode).toBe(409);
      expect(conflictApiErr.details).toMatchObject({
        expectedVersion: 1,
        actualVersion: 2,
        currentEntity: {
          id: created.id,
          title: "PostgreSQL 17 Full-Text Search Guide",
          version: 2,
        },
      });

      const afterConflict = await resourceService.getById(userA.actor, wsId, created.id);
      expect(afterConflict.title).toBe("PostgreSQL 17 Full-Text Search Guide");
      expect(afterConflict.version).toBe(2);

      // Favorite / Unfavorite
      const favorited = await resourceService.toggleFavorite(userA.actor, wsId, created.id);
      expect(favorited.isFavorite).toBe(true);
      expect(favorited.version).toBe(3);

      const unfavorited = await resourceService.toggleFavorite(userA.actor, wsId, created.id, {
        isFavorite: false,
      });
      expect(unfavorited.isFavorite).toBe(false);
      expect(unfavorited.version).toBe(4);

      // Archive / Unarchive
      const archived = await resourceService.toggleArchive(userA.actor, wsId, created.id, {
        isArchived: true,
      });
      expect(archived.isArchived).toBe(true);
      expect(archived.archivedAt).not.toBeNull();

      const unarchived = await resourceService.toggleArchive(userA.actor, wsId, created.id, {
        isArchived: false,
      });
      expect(unarchived.isArchived).toBe(false);
      expect(unarchived.archivedAt).toBeNull();

      // Move to Trash -> Restore
      const trashed = await resourceService.moveToTrash(userA.actor, wsId, created.id);
      expect(trashed.isTrashed).toBe(true);
      expect(trashed.trashedAt).not.toBeNull();

      // Cannot toggle archive while trashed
      await expect(
        resourceService.toggleArchive(userA.actor, wsId, created.id, { isArchived: true }),
      ).rejects.toMatchObject({ code: "CONFLICT", statusCode: 409 });

      const restored = await resourceService.restoreFromTrash(userA.actor, wsId, created.id);
      expect(restored.isTrashed).toBe(false);
      expect(restored.trashedAt).toBeNull();

      // Permanent Delete
      const deleted = await resourceService.deletePermanently(userA.actor, wsId, created.id);
      expect(deleted.deletedId).toBe(created.id);
      await expect(resourceService.getById(userA.actor, wsId, created.id)).rejects.toMatchObject({
        code: "NOT_FOUND",
        statusCode: 404,
      });

      // Empty Trash purges only trashed resources
      const keepActive = await resourceService.create(userA.actor, wsId, {
        title: "Keep Active Resource",
        url: "https://example.org/keep",
      });
      const trashOne = await resourceService.create(userA.actor, wsId, {
        title: "Trash Candidate 1",
        url: "https://example.org/trash-1",
      });
      const trashTwo = await resourceService.create(userA.actor, wsId, {
        title: "Trash Candidate 2",
        url: "https://example.org/trash-2",
      });
      await resourceService.moveToTrash(userA.actor, wsId, trashOne.id);
      await resourceService.moveToTrash(userA.actor, wsId, trashTwo.id);

      const emptied = await resourceService.emptyTrash(userA.actor, wsId);
      expect(emptied.deletedCount).toBe(2);
      expect(emptied.deletedIds).toEqual(expect.arrayContaining([trashOne.id, trashTwo.id]));

      // Active resource remains untouched
      const stillAlive = await resourceService.getById(userA.actor, wsId, keepActive.id);
      expect(stillAlive.id).toBe(keepActive.id);

      // Cleanup keepActive so later tests start from a clean workspace state
      await resourceService.deletePermanently(userA.actor, wsId, keepActive.id);

      // Verify audit_logs and sync_changes recorded all lifecycle actions
      const auditActions = (
        await handle.db
          .select({ action: schema.auditLogs.action })
          .from(schema.auditLogs)
          .where(eq(schema.auditLogs.workspaceId, wsId))
      ).map((row) => row.action);

      expect(auditActions).toEqual(
        expect.arrayContaining([
          "resource.create",
          "resource.update",
          "resource.favorite",
          "resource.unfavorite",
          "resource.archive",
          "resource.unarchive",
          "resource.trash",
          "resource.restore",
          "resource.delete_permanent",
          "resource.empty_trash",
        ]),
      );

      const syncRows = await handle.db
        .select()
        .from(schema.syncChanges)
        .where(eq(schema.syncChanges.workspaceId, wsId));
      expect(syncRows.length).toBeGreaterThanOrEqual(10);
    });
  });

  describe("Collections CRUD, Tags CRUD, M:N Linking & Active Counts", () => {
    it("manages collections with nesting and tags with normalized slug uniqueness and accurate active counts", async () => {
      const wsId = userA.personalWorkspaceId;

      const parentCol = await collectionService.create(userA.actor, wsId, {
        name: "Engineering",
        icon: "code-2",
        color: "blue",
      });
      const childCol = await collectionService.create(userA.actor, wsId, {
        name: "Databases",
        parentId: parentCol.id,
        icon: "database",
        color: "emerald",
      });

      // Rejects self-parenting or circular hierarchy
      await expect(
        collectionService.update(userA.actor, wsId, parentCol.id, { parentId: childCol.id }),
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR", statusCode: 400 });

      // Tags normalized slug uniqueness (case & punctuation normalize to same slug)
      const tagPg = await tagService.create(userA.actor, wsId, {
        name: "PostgreSQL",
        color: "blue",
      });
      expect(tagPg.slug).toBe("postgresql");

      await expect(
        tagService.create(userA.actor, wsId, {
          name: "  postgresql  ",
          color: "cyan",
        }),
      ).rejects.toMatchObject({ code: "CONFLICT", statusCode: 409 });

      const tagUi = await tagService.create(userA.actor, wsId, {
        name: "UI/UX Design",
        color: "purple",
      });
      expect(tagUi.slug).toBe("ui-ux-design");

      // Link M:N collections & tags to resources
      const r1 = await resourceService.create(userA.actor, wsId, {
        title: "Drizzle ORM Reference",
        url: "https://orm.drizzle.team/docs/overview",
        collectionIds: [parentCol.id, childCol.id],
        tagIds: [tagPg.id],
      });
      const r2 = await resourceService.create(userA.actor, wsId, {
        title: "Archived PG Note",
        notes: "Old note",
        resourceTypeSlug: "note",
        collectionIds: [childCol.id],
        tagIds: [tagPg.id, tagUi.id],
        isArchived: true,
      });

      expect(r1.collections.map((c) => c.id)).toEqual(
        expect.arrayContaining([parentCol.id, childCol.id]),
      );
      expect(r1.tags.map((t) => t.id)).toEqual([tagPg.id]);

      // Counts reflect ONLY active (non-archived, non-trashed) resources
      const collections = await collectionService.list(userA.actor, wsId);
      const childLoaded = collections.find((c) => c.id === childCol.id);
      const parentLoaded = collections.find((c) => c.id === parentCol.id);
      expect(parentLoaded?.resourceCount).toBe(1);
      expect(childLoaded?.resourceCount).toBe(1);

      const tags = await tagService.list(userA.actor, wsId);
      expect(tags.find((t) => t.id === tagPg.id)?.resourceCount).toBe(1);
      expect(tags.find((t) => t.id === tagUi.id)?.resourceCount).toBe(0);

      // Update collection & tag + verify collection optimistic concurrency (409 VERSION_CONFLICT)
      const renamedCol = await collectionService.update(userA.actor, wsId, childCol.id, {
        name: "Relational Databases",
        expectedVersion: 1,
      });
      expect(renamedCol.name).toBe("Relational Databases");
      expect(renamedCol.version).toBe(2);

      await expect(
        collectionService.update(userA.actor, wsId, childCol.id, {
          name: "Stale Collection Rename",
          expectedVersion: 1,
        }),
      ).rejects.toMatchObject({ code: "VERSION_CONFLICT", statusCode: 409 });

      // Trashing active resource decrements collection & tag counts; restoring increments them back
      await resourceService.moveToTrash(userA.actor, wsId, r1.id);
      const colsAfterTrash = await collectionService.list(userA.actor, wsId);
      expect(colsAfterTrash.find((c) => c.id === childCol.id)?.resourceCount).toBe(0);
      const tagsAfterTrash = await tagService.list(userA.actor, wsId);
      expect(tagsAfterTrash.find((t) => t.id === tagPg.id)?.resourceCount).toBe(0);

      await resourceService.restoreFromTrash(userA.actor, wsId, r1.id);
      const colsAfterRestore = await collectionService.list(userA.actor, wsId);
      expect(colsAfterRestore.find((c) => c.id === childCol.id)?.resourceCount).toBe(1);

      const renamedTag = await tagService.update(userA.actor, wsId, tagUi.id, {
        name: "Design Systems",
        color: "amber",
      });
      expect(renamedTag.slug).toBe("design-systems");
      expect(renamedTag.color).toBe("amber");

      // Delete collection & tag cleanly unlinks without deleting resources
      await collectionService.delete(userA.actor, wsId, childCol.id);
      await collectionService.delete(userA.actor, wsId, parentCol.id);
      await tagService.delete(userA.actor, wsId, tagPg.id);
      await tagService.delete(userA.actor, wsId, tagUi.id);

      const r1After = await resourceService.getById(userA.actor, wsId, r1.id);
      expect(r1After.collections).toHaveLength(0);
      expect(r1After.tags).toHaveLength(0);

      // Verify collection & tag mutations were audited
      const colTagAudits = (
        await handle.db
          .select({ action: schema.auditLogs.action })
          .from(schema.auditLogs)
          .where(eq(schema.auditLogs.workspaceId, wsId))
      ).map((row) => row.action);
      expect(colTagAudits).toEqual(
        expect.arrayContaining([
          "collection.create",
          "collection.update",
          "collection.delete",
          "tag.create",
          "tag.update",
          "tag.delete",
        ]),
      );

      // Cleanup resources
      await resourceService.deletePermanently(userA.actor, wsId, r1.id);
      await resourceService.deletePermanently(userA.actor, wsId, r2.id);
    });
  });

  describe("PostgreSQL Native Full-Text Search, Filters, Sorting, Pagination & Stats", () => {
    it("ranks FTS + pg_trgm results, combines filters, sorts accurately, paginates cursors, and computes exact stats", async () => {
      const ws = await workspaceService.createTeamWorkspace(userA.actor, {
        name: "Search Lab Workspace",
      });
      const wsId = ws.id;

      const colDev = await collectionService.create(userA.actor, wsId, { name: "Development" });
      const colDesign = await collectionService.create(userA.actor, wsId, { name: "Design" });
      const tagReact = await tagService.create(userA.actor, wsId, { name: "React", color: "blue" });
      const tagTs = await tagService.create(userA.actor, wsId, {
        name: "TypeScript",
        color: "cyan",
      });
      const tagUnused = await tagService.create(userA.actor, wsId, {
        name: "UnusedTag",
        color: "neutral",
      });

      const rA = await resourceService.create(userA.actor, wsId, {
        title: "Alpha React Architecture",
        url: "https://react.dev/learn",
        description: "Comprehensive component patterns for modern interfaces.",
        resourceTypeSlug: "documentation",
        collectionIds: [colDev.id],
        tagIds: [tagReact.id, tagTs.id],
        isFavorite: true,
      });

      const rB = await resourceService.create(userA.actor, wsId, {
        title: "Beta Tailwind Design Tokens",
        url: "https://tailwindcss.com/docs",
        description: "Utility-first styling with dark inset surfaces.",
        resourceTypeSlug: "article",
        collectionIds: [colDesign.id],
        tagIds: [tagReact.id],
        isFavorite: false,
      });

      const rC = await resourceService.create(userA.actor, wsId, {
        title: "Gamma Postgres Indexing Deep Dive",
        url: "https://github.com/postgres/postgres",
        description: "GIN indexes, tsvector weights, and trigram similarity matching.",
        resourceTypeSlug: "github_repository",
        collectionIds: [colDev.id],
        tagIds: [tagTs.id],
        isFavorite: false,
      });

      const rArchived = await resourceService.create(userA.actor, wsId, {
        title: "Delta Archived Favorite",
        url: "https://archived.example.com/guide",
        description: "Archived item that stays favorite.",
        resourceTypeSlug: "bookmark",
        collectionIds: [colDev.id],
        tagIds: [tagUnused.id],
        isFavorite: true,
        isArchived: true,
      });

      const rTrashed = await resourceService.create(userA.actor, wsId, {
        title: "Epsilon Trashed Item",
        url: "https://trashed.example.com/item",
        resourceTypeSlug: "note",
        notes: "Should only appear in trash view",
      });
      await resourceService.moveToTrash(userA.actor, wsId, rTrashed.id);

      // 1. Exact workspace stats
      const stats = await searchService.getWorkspaceStats(userA.actor, wsId);
      expect(stats).toEqual({
        totalResources: 3, // rA, rB, rC (excludes archived & trashed)
        favoritesCount: 2, // rA + rArchived (non-trashed favorites)
        collectionsCount: 2,
        tagsUsedCount: 2, // tagReact & tagTs used on active resources (tagUnused only on archived)
        archivedCount: 1,
        trashedCount: 1,
      });

      // 2. Native PostgreSQL FTS (`websearch_to_tsquery` + weighted `tsvector`)
      const ftsMatch = await searchService.searchResources(userA.actor, wsId, {
        q: "tsvector trigram",
        sort: "relevance",
      });
      expect(ftsMatch.totalCount).toBe(1);
      expect(ftsMatch.items[0]?.id).toBe(rC.id);

      // 3. Trigram typo-tolerant match (`pg_trgm` similarity on title)
      const fuzzyMatch = await searchService.searchResources(userA.actor, wsId, {
        q: "Tailwnd Desgn",
        sort: "relevance",
      });
      expect(fuzzyMatch.items.some((item) => item.id === rB.id)).toBe(true);

      // 4. Tag name search match
      const tagSearch = await searchService.searchResources(userA.actor, wsId, {
        q: "TypeScript",
      });
      expect(tagSearch.items.map((i) => i.id)).toEqual(expect.arrayContaining([rA.id, rC.id]));

      // 5. Combinable filters: collection + tags (AND) + resourceTypes + domain
      const combined = await searchService.searchResources(userA.actor, wsId, {
        view: "all",
        collectionId: colDev.id,
        tagIds: [tagReact.id, tagTs.id],
        resourceTypes: ["documentation"],
        domain: "react.dev",
      });
      expect(combined.totalCount).toBe(1);
      expect(combined.items[0]?.id).toBe(rA.id);

      // 6. Views: favorites, archive, trash
      const favView = await searchService.searchResources(userA.actor, wsId, {
        view: "favorites",
      });
      expect(favView.items.map((i) => i.id)).toEqual(expect.arrayContaining([rA.id, rArchived.id]));

      const archView = await searchService.searchResources(userA.actor, wsId, { view: "archive" });
      expect(archView.items.map((i) => i.id)).toEqual([rArchived.id]);

      const trashView = await searchService.searchResources(userA.actor, wsId, { view: "trash" });
      expect(trashView.items.map((i) => i.id)).toEqual([rTrashed.id]);

      // 7. Sort orders: title_asc, favorites_first, type_asc, date_asc, date_desc
      const byTitle = await searchService.searchResources(userA.actor, wsId, {
        sort: "title_asc",
      });
      expect(byTitle.items.map((i) => i.title)).toEqual([
        "Alpha React Architecture",
        "Beta Tailwind Design Tokens",
        "Gamma Postgres Indexing Deep Dive",
      ]);

      const byFav = await searchService.searchResources(userA.actor, wsId, {
        sort: "favorites_first",
      });
      expect(byFav.items[0]?.id).toBe(rA.id);

      const byType = await searchService.searchResources(userA.actor, wsId, { sort: "type_asc" });
      expect(byType.items.map((i) => i.resourceType.label)).toEqual([
        "Article",
        "Documentation",
        "GitHub Repository",
      ]);

      const byDateAsc = await searchService.searchResources(userA.actor, wsId, {
        sort: "date_asc",
      });
      const byDateDesc = await searchService.searchResources(userA.actor, wsId, {
        sort: "date_desc",
      });
      expect(byDateAsc.items.map((i) => i.id)).toEqual(
        [...byDateDesc.items.map((i) => i.id)].reverse(),
      );

      // 8. Cursor pagination
      const page1 = await searchService.searchResources(userA.actor, wsId, {
        sort: "title_asc",
        limit: 2,
      });
      expect(page1.totalCount).toBe(3);
      expect(page1.items).toHaveLength(2);
      expect(page1.nextCursor).toBeTruthy();

      const page2 = await searchService.searchResources(userA.actor, wsId, {
        sort: "title_asc",
        limit: 2,
        cursor: page1.nextCursor!,
      });
      expect(page2.totalCount).toBe(3);
      expect(page2.items).toHaveLength(1);
      expect(page2.items[0]?.id).toBe(rC.id);
      expect(page2.nextCursor).toBeNull();

      // 9. Invalid pagination cursor rejected with 400 VALIDATION_ERROR
      await expect(
        searchService.searchResources(userA.actor, wsId, { cursor: "not-a-valid-cursor!!!" }),
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR", statusCode: 400 });

      // 10. websearch_to_tsquery boolean OR & quoted phrase semantics (proving genuine PG FTS, not plain ILIKE)
      const orQuery = await searchService.searchResources(userA.actor, wsId, {
        q: "patterns OR trigram",
      });
      expect(orQuery.items.map((i) => i.id)).toEqual(expect.arrayContaining([rA.id, rC.id]));
      expect(orQuery.items.map((i) => i.id)).not.toContain(rB.id);

      const phraseQuery = await searchService.searchResources(userA.actor, wsId, {
        q: '"tsvector weights"',
      });
      expect(phraseQuery.items.map((i) => i.id)).toEqual([rC.id]);
    });
  });

  describe("STRICT Multi-User Isolation & Workspace RBAC Enforcement", () => {
    it("blocks User B from every read, search, stats, mutation, collection, and tag operation on User A's private Personal Workspace", async () => {
      const wsA = userA.personalWorkspaceId;
      const wsB = userB.personalWorkspaceId;

      const colA = await collectionService.create(userA.actor, wsA, { name: "Private Col A" });
      const tagA = await tagService.create(userA.actor, wsA, { name: "SecretTagA" });
      const resA = await resourceService.create(userA.actor, wsA, {
        title: "Top Secret User A Resource",
        url: "https://secret-alpha.example.com/vault",
        collectionIds: [colA.id],
        tagIds: [tagA.id],
      });

      // User B workspace listing never contains User A's personal workspace
      const bWorkspaces = await workspaceService.listForActor(userB.actor);
      expect(bWorkspaces.some((w) => w.id === wsA)).toBe(false);

      // User B CANNOT read, search, list stats, or list resource types in User A's workspace -> 403 AuthError
      await expect(searchService.searchResources(userB.actor, wsA, {})).rejects.toThrow(AuthError);
      await expect(searchService.getWorkspaceStats(userB.actor, wsA)).rejects.toThrow(AuthError);
      await expect(workspaceService.listResourceTypes(userB.actor, wsA)).rejects.toThrow(AuthError);
      await expect(resourceService.getById(userB.actor, wsA, resA.id)).rejects.toThrow(AuthError);
      await expect(collectionService.list(userB.actor, wsA)).rejects.toThrow(AuthError);
      await expect(tagService.list(userB.actor, wsA)).rejects.toThrow(AuthError);

      // User B CANNOT mutate User A's resources, collections, or tags -> 403 AuthError
      await expect(
        resourceService.create(userB.actor, wsA, { title: "Injected", url: "https://evil.test" }),
      ).rejects.toThrow(AuthError);
      await expect(
        resourceService.update(userB.actor, wsA, resA.id, {
          title: "Hijacked",
          expectedVersion: 1,
        }),
      ).rejects.toThrow(AuthError);
      await expect(resourceService.toggleFavorite(userB.actor, wsA, resA.id)).rejects.toThrow(
        AuthError,
      );
      await expect(resourceService.toggleArchive(userB.actor, wsA, resA.id)).rejects.toThrow(
        AuthError,
      );
      await expect(resourceService.moveToTrash(userB.actor, wsA, resA.id)).rejects.toThrow(
        AuthError,
      );
      await expect(resourceService.restoreFromTrash(userB.actor, wsA, resA.id)).rejects.toThrow(
        AuthError,
      );
      await expect(resourceService.deletePermanently(userB.actor, wsA, resA.id)).rejects.toThrow(
        AuthError,
      );
      await expect(resourceService.emptyTrash(userB.actor, wsA)).rejects.toThrow(AuthError);
      await expect(
        collectionService.create(userB.actor, wsA, { name: "Injected Col" }),
      ).rejects.toThrow(AuthError);
      await expect(
        collectionService.update(userB.actor, wsA, colA.id, { name: "Hijacked Col" }),
      ).rejects.toThrow(AuthError);
      await expect(collectionService.delete(userB.actor, wsA, colA.id)).rejects.toThrow(AuthError);
      await expect(tagService.create(userB.actor, wsA, { name: "InjectedTag" })).rejects.toThrow(
        AuthError,
      );
      await expect(
        tagService.update(userB.actor, wsA, tagA.id, { name: "HijackedTag" }),
      ).rejects.toThrow(AuthError);
      await expect(tagService.delete(userB.actor, wsA, tagA.id)).rejects.toThrow(AuthError);

      // Cross-tenant IDOR: User B passing User A's entity IDs against User B's OWN workspace -> 404 NOT_FOUND
      await expect(resourceService.getById(userB.actor, wsB, resA.id)).rejects.toMatchObject({
        code: "NOT_FOUND",
        statusCode: 404,
      });
      await expect(
        resourceService.update(userB.actor, wsB, resA.id, {
          title: "Cross-WS Tamper",
          expectedVersion: 1,
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND", statusCode: 404 });
      await expect(resourceService.toggleFavorite(userB.actor, wsB, resA.id)).rejects.toMatchObject(
        { code: "NOT_FOUND", statusCode: 404 },
      );
      await expect(resourceService.toggleArchive(userB.actor, wsB, resA.id)).rejects.toMatchObject({
        code: "NOT_FOUND",
        statusCode: 404,
      });
      await expect(resourceService.moveToTrash(userB.actor, wsB, resA.id)).rejects.toMatchObject({
        code: "NOT_FOUND",
        statusCode: 404,
      });
      await expect(
        resourceService.restoreFromTrash(userB.actor, wsB, resA.id),
      ).rejects.toMatchObject({ code: "NOT_FOUND", statusCode: 404 });
      await expect(
        resourceService.deletePermanently(userB.actor, wsB, resA.id),
      ).rejects.toMatchObject({ code: "NOT_FOUND", statusCode: 404 });
      await expect(collectionService.getById(userB.actor, wsB, colA.id)).rejects.toMatchObject({
        code: "NOT_FOUND",
        statusCode: 404,
      });
      await expect(
        collectionService.update(userB.actor, wsB, colA.id, { name: "IDOR Col" }),
      ).rejects.toMatchObject({ code: "NOT_FOUND", statusCode: 404 });
      await expect(collectionService.delete(userB.actor, wsB, colA.id)).rejects.toMatchObject({
        code: "NOT_FOUND",
        statusCode: 404,
      });
      await expect(tagService.getById(userB.actor, wsB, tagA.id)).rejects.toMatchObject({
        code: "NOT_FOUND",
        statusCode: 404,
      });
      await expect(
        tagService.update(userB.actor, wsB, tagA.id, { name: "IDOR Tag" }),
      ).rejects.toMatchObject({ code: "NOT_FOUND", statusCode: 404 });
      await expect(tagService.delete(userB.actor, wsB, tagA.id)).rejects.toMatchObject({
        code: "NOT_FOUND",
        statusCode: 404,
      });
      await expect(
        resourceService.create(userB.actor, wsB, {
          title: "Cross-WS Col Link",
          url: "https://beta.example.com",
          collectionIds: [colA.id],
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND", statusCode: 404 });
      await expect(
        resourceService.create(userB.actor, wsB, {
          title: "Cross-WS Tag Link",
          url: "https://beta.example.com",
          tagIds: [tagA.id],
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND", statusCode: 404 });

      // User B CANNOT import into or export from User A's private Personal Workspace -> 403 AuthError
      await expect(
        importExportService.previewImport(userB.actor, wsA, {
          format: "csv",
          content: "title,url\nIntruder,https://evil.example.com",
          duplicatePolicy: "skip",
        }),
      ).rejects.toThrow(AuthError);
      await expect(
        importExportService.executeImport(userB.actor, wsA, {
          format: "csv",
          content: "title,url\nIntruder,https://evil.example.com",
          duplicatePolicy: "skip",
        }),
      ).rejects.toThrow(AuthError);
      await expect(
        importExportService.exportWorkspace(userB.actor, wsA, { format: "json" }),
      ).rejects.toThrow(AuthError);

      // User B searching their own workspace never leaks User A's data
      const bSearch = await searchService.searchResources(userB.actor, wsB, { q: "Top Secret" });
      expect(bSearch.totalCount).toBe(0);
      expect(bSearch.items).toHaveLength(0);
    });

    it("enforces viewer read-only restrictions, editor ownership rules, and workspace-pinned PAT scopes in a shared Team Workspace", async () => {
      const teamWs = await workspaceService.createTeamWorkspace(userA.actor, {
        name: "RBAC Verification Team",
      });

      await handle.db.insert(schema.workspaceMembers).values([
        { workspaceId: teamWs.id, userId: viewerUser.actor.userId, role: "viewer" },
        { workspaceId: teamWs.id, userId: editorUser.actor.userId, role: "editor" },
      ]);

      const ownerResource = await resourceService.create(userA.actor, teamWs.id, {
        title: "Owner Resource",
        url: "https://owner.example.com",
      });
      const editorResource = await resourceService.create(editorUser.actor, teamWs.id, {
        title: "Editor Resource",
        url: "https://editor.example.com",
      });

      // Viewer CAN read, search, read stats, and export (export:read)
      const viewerSearch = await searchService.searchResources(viewerUser.actor, teamWs.id, {});
      expect(viewerSearch.totalCount).toBe(2);
      const viewerStats = await searchService.getWorkspaceStats(viewerUser.actor, teamWs.id);
      expect(viewerStats.totalResources).toBe(2);
      const viewerExport = await importExportService.exportWorkspace(viewerUser.actor, teamWs.id, {
        format: "json",
      });
      expect(viewerExport.resourceCount).toBe(2);

      // Viewer CANNOT create, update, favorite, archive, trash, delete, empty trash, mutate collections/tags, or import
      await expect(
        resourceService.create(viewerUser.actor, teamWs.id, { title: "Denied" }),
      ).rejects.toThrow(AuthError);
      await expect(
        resourceService.update(viewerUser.actor, teamWs.id, ownerResource.id, {
          title: "Denied",
          expectedVersion: 1,
        }),
      ).rejects.toThrow(AuthError);
      await expect(
        resourceService.toggleFavorite(viewerUser.actor, teamWs.id, ownerResource.id),
      ).rejects.toThrow(AuthError);
      await expect(
        resourceService.moveToTrash(viewerUser.actor, teamWs.id, ownerResource.id),
      ).rejects.toThrow(AuthError);
      await expect(
        resourceService.deletePermanently(viewerUser.actor, teamWs.id, ownerResource.id),
      ).rejects.toThrow(AuthError);
      await expect(resourceService.emptyTrash(viewerUser.actor, teamWs.id)).rejects.toThrow(
        AuthError,
      );
      await expect(
        collectionService.create(viewerUser.actor, teamWs.id, { name: "Denied Col" }),
      ).rejects.toThrow(AuthError);
      await expect(
        tagService.create(viewerUser.actor, teamWs.id, { name: "DeniedTag" }),
      ).rejects.toThrow(AuthError);
      await expect(
        importExportService.previewImport(viewerUser.actor, teamWs.id, {
          format: "csv",
          content: "title,url\nDenied Import,https://denied.example.com",
          duplicatePolicy: "skip",
        }),
      ).rejects.toThrow(AuthError);
      await expect(
        importExportService.executeImport(viewerUser.actor, teamWs.id, {
          format: "csv",
          content: "title,url\nDenied Import,https://denied.example.com",
          duplicatePolicy: "skip",
        }),
      ).rejects.toThrow(AuthError);

      // Editor CANNOT permanently delete another member's resource, but CAN delete their own
      await expect(
        resourceService.deletePermanently(editorUser.actor, teamWs.id, ownerResource.id),
      ).rejects.toThrow(AuthError);
      const deletedOwn = await resourceService.deletePermanently(
        editorUser.actor,
        teamWs.id,
        editorResource.id,
      );
      expect(deletedOwn.deletedId).toBe(editorResource.id);

      // Workspace-pinned read-only PAT can read/export in pinned workspace, cannot mutate, and cannot touch another workspace
      const readOnlyPat = await tokenService.createToken(userA.actor, {
        workspaceId: teamWs.id,
        name: "Read Only Integration PAT",
        scopes: ["resources:read", "collections:read", "tags:read", "export:read"],
      });
      const patActor = await requireActorFromHeaders(
        new Headers({ authorization: `Bearer ${readOnlyPat.token}` }),
        { auth, db: handle.db },
      );

      const patSearch = await searchService.searchResources(patActor, teamWs.id, {});
      expect(patSearch.totalCount).toBe(1);
      const patExport = await importExportService.exportWorkspace(patActor, teamWs.id, {
        format: "csv",
      });
      expect(patExport.resourceCount).toBe(1);

      await expect(
        resourceService.create(patActor, teamWs.id, { title: "PAT Denied Write" }),
      ).rejects.toThrow(AuthError);
      await expect(
        importExportService.executeImport(patActor, teamWs.id, {
          format: "csv",
          content: "title,url\nPAT Denied,https://denied.example.com",
          duplicatePolicy: "skip",
        }),
      ).rejects.toThrow(AuthError);
      // Pinned to teamWs -> denied on userA's own personal workspace too!
      await expect(
        searchService.searchResources(patActor, userA.personalWorkspaceId, {}),
      ).rejects.toThrow(AuthError);
    });
  });

  describe("Import & Export (Netscape HTML, ResourceVault JSON v1, RFC-4180 CSV)", () => {
    it("executes dry-run previews, duplicate policies (skip/update/create_duplicate), malicious URL rejection, CSV formula neutralization, and lossless JSON round-trip", async () => {
      const importWs = await workspaceService.createTeamWorkspace(userA.actor, {
        name: "Import Export Lab",
      });
      const wsId = importWs.id;

      // 1. Netscape HTML Bookmark import: dry-run preview does NOT mutate DB
      const netscapeHtml = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
  <DT><H3>Engineering</H3>
  <DL><p>
    <DT><H3>PostgreSQL</H3>
    <DL><p>
      <DT><A HREF="https://www.postgresql.org/docs/?utm_source=browser" ADD_DATE="1700000000">PostgreSQL Docs</A>
      <DD>Official PostgreSQL documentation.
      <DT><A HREF="javascript:alert('xss')">Malicious Bookmark</A>
    </DL><p>
    <DT><A HREF="https://orm.drizzle.team">Drizzle ORM</A>
    <DD>TypeScript SQL ORM.
  </DL><p>
</DL><p>`;

      const htmlPreview = await importExportService.previewImport(userA.actor, wsId, {
        format: "html",
        content: netscapeHtml,
        duplicatePolicy: "skip",
      });
      expect(htmlPreview.total).toBe(3);
      expect(htmlPreview.valid).toBe(2);
      expect(htmlPreview.invalid).toBe(1);
      expect(htmlPreview.duplicates).toBe(0);
      expect(htmlPreview.errors).toHaveLength(1);
      expect(htmlPreview.newCollections).toEqual(
        expect.arrayContaining(["Engineering", "Engineering / PostgreSQL"]),
      );

      // Verify dry-run preview left DB completely clean
      const statsBeforeExecute = await searchService.getWorkspaceStats(userA.actor, wsId);
      expect(statsBeforeExecute.totalResources).toBe(0);
      expect(statsBeforeExecute.collectionsCount).toBe(0);

      // Execute Netscape HTML import
      const htmlExec = await importExportService.executeImport(userA.actor, wsId, {
        format: "html",
        content: netscapeHtml,
        duplicatePolicy: "skip",
      });
      expect(htmlExec.created).toBe(2);
      expect(htmlExec.failed).toBe(1);
      expect(htmlExec.collectionsCreated).toBe(2);

      const colsAfterHtml = await collectionService.list(userA.actor, wsId);
      const engCol = colsAfterHtml.find((c) => c.name === "Engineering");
      const pgCol = colsAfterHtml.find((c) => c.name === "Engineering / PostgreSQL");
      expect(engCol).toBeDefined();
      expect(pgCol).toBeDefined();

      // 2. Duplicate policies: skip, update, create_duplicate (same normalized URL ignoring www & utm_source!)
      const csvDuplicatePayload = [
        "title,url,description,resourceType,collections,tags,isFavorite,isArchived",
        '"PostgreSQL 17 Updated","https://postgresql.org/docs","Updated via CSV import",documentation,Engineering,"PostgreSQL; Database",true,false',
        '"Formula Danger =SUM(A1:A2)","https://csv-safe.example.com","@cmd|+calc|-expr",article,Engineering,"CSV",false,false',
        '"Bad Data Scheme","data:text/html,<h1>nope</h1>","Blocked",bookmark,,,false,false',
        '"Bad File Scheme","file:///etc/shadow","Blocked",bookmark,,,false,false',
      ].join("\n");

      // 2a. Preview with policy = "skip"
      const skipPreview = await importExportService.previewImport(userA.actor, wsId, {
        format: "csv",
        content: csvDuplicatePayload,
        duplicatePolicy: "skip",
      });
      expect(skipPreview.total).toBe(4);
      expect(skipPreview.valid).toBe(2);
      expect(skipPreview.invalid).toBe(2);
      expect(skipPreview.duplicates).toBe(1);
      expect(
        skipPreview.sampleItems.find((i) => i.url === "https://postgresql.org/docs")?.action,
      ).toBe("skip");

      // 2b. Execute with policy = "skip": skips existing postgresql.org/docs, creates csv-safe.example.com
      const skipExec = await importExportService.executeImport(userA.actor, wsId, {
        format: "csv",
        content: csvDuplicatePayload,
        duplicatePolicy: "skip",
      });
      expect(skipExec.created).toBe(1);
      expect(skipExec.skipped).toBe(1);
      expect(skipExec.updated).toBe(0);
      expect(skipExec.failed).toBe(2);

      // 2c. Execute with policy = "update": updates existing postgresql.org/docs title/description/favorite/tags
      const updateExec = await importExportService.executeImport(userA.actor, wsId, {
        format: "csv",
        content: [
          "title,url,description,resourceType,collections,tags,isFavorite,isArchived",
          '"PostgreSQL 17 Updated","https://postgresql.org/docs","Updated via CSV import",documentation,Engineering,"PostgreSQL; Database",true,false',
        ].join("\n"),
        duplicatePolicy: "update",
      });
      expect(updateExec.updated).toBe(1);
      expect(updateExec.created).toBe(0);

      const updatedSearch = await searchService.searchResources(userA.actor, wsId, {
        q: "PostgreSQL 17 Updated",
      });
      expect(updatedSearch.totalCount).toBe(1);
      expect(updatedSearch.items[0]?.isFavorite).toBe(true);
      expect(updatedSearch.items[0]?.resourceType.slug).toBe("documentation");
      expect(updatedSearch.items[0]?.tags.map((t) => t.slug)).toEqual(
        expect.arrayContaining(["postgresql", "database"]),
      );

      // 2d. Execute with policy = "create_duplicate": inserts second row with same URL
      const dupExec = await importExportService.executeImport(userA.actor, wsId, {
        format: "csv",
        content: [
          "title,url,description",
          '"PostgreSQL Docs Duplicate Copy","https://postgresql.org/docs","Intentional duplicate"',
        ].join("\n"),
        duplicatePolicy: "create_duplicate",
      });
      expect(dupExec.created).toBe(1);

      const dupCheck = await searchService.searchResources(userA.actor, wsId, {
        domain: "postgresql.org",
      });
      expect(dupCheck.totalCount).toBe(2);

      // 3. Export CSV verifies OWASP formula neutralization
      const csvExport = await importExportService.exportWorkspace(userA.actor, wsId, {
        format: "csv",
      });
      expect(csvExport.contentType).toContain("text/csv");
      expect(csvExport.filename).toMatch(/\.csv$/);
      expect(csvExport.resourceCount).toBe(4);
      // Formula-starting description "@cmd|+calc|-expr" is neutralized with leading apostrophe
      expect(csvExport.content).toContain("'@cmd|+calc|-expr");

      // 4. Export Netscape HTML verifies valid bookmark HTML output
      const htmlExport = await importExportService.exportWorkspace(userA.actor, wsId, {
        format: "html",
      });
      expect(htmlExport.contentType).toContain("text/html");
      expect(htmlExport.filename).toMatch(/\.html$/);
      expect(htmlExport.content).toContain("NETSCAPE-Bookmark-file-1");
      expect(htmlExport.content).toContain("https://orm.drizzle.team");

      // 5. Add an archived note with rich content + metadata, then verify lossless ResourceVault JSON v1 round-trip!
      await resourceService.create(userA.actor, wsId, {
        title: "Archived Architecture Note",
        description: "Preserved across JSON backup",
        notes: "# Deep Markdown Notes\nSelf-hosted PostgreSQL 17.",
        resourceTypeSlug: "note",
        isFavorite: true,
        isArchived: true,
        metadata: { release: "v1", lossless: true },
      });

      const jsonExport = await importExportService.exportWorkspace(userA.actor, wsId, {
        format: "json",
      });
      expect(jsonExport.contentType).toContain("application/json");
      expect(jsonExport.resourceCount).toBe(5); // 4 active + 1 archived

      // Import the exported JSON backup into a completely clean target workspace
      const restoreWs = await workspaceService.createTeamWorkspace(userA.actor, {
        name: "Lossless Restore Target",
      });
      const jsonRestore = await importExportService.executeImport(userA.actor, restoreWs.id, {
        format: "json",
        content: jsonExport.content,
        duplicatePolicy: "create_duplicate",
      });
      expect(jsonRestore.created).toBe(5);
      expect(jsonRestore.failed).toBe(0);

      const restoredActive = await searchService.searchResources(userA.actor, restoreWs.id, {
        view: "all",
      });
      expect(restoredActive.totalCount).toBe(4);

      const restoredArchived = await searchService.searchResources(userA.actor, restoreWs.id, {
        view: "archive",
      });
      expect(restoredArchived.totalCount).toBe(1);
      const restoredNote = restoredArchived.items[0]!;
      expect(restoredNote.title).toBe("Archived Architecture Note");
      expect(restoredNote.isFavorite).toBe(true);
      expect(restoredNote.isArchived).toBe(true);
      expect(restoredNote.content).toContain("Self-hosted PostgreSQL 17.");
      expect(restoredNote.metadata).toMatchObject({ release: "v1", lossless: true });

      // 6. Verify audit_logs captured resource.import and resource.export
      const importExportAudits = (
        await handle.db
          .select({ action: schema.auditLogs.action })
          .from(schema.auditLogs)
          .where(eq(schema.auditLogs.workspaceId, wsId))
      ).map((row) => row.action);
      expect(importExportAudits).toEqual(
        expect.arrayContaining(["resource.import", "resource.export"]),
      );
    });
  });
});
