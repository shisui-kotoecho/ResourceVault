import {
  eq,
  generateId,
  isUuidV7,
  schema,
  seedSystemResourceTypes,
  sql,
  SYSTEM_RESOURCE_TYPES,
} from "@rv/database";
import { createTestDatabase, type TestDatabaseHandle } from "@rv/database/testing";
import { BUILT_IN_RESOURCE_TYPE_SLUGS } from "@rv/types";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

describe("PostgreSQL schema, migrations, triggers, and workspace constraints", () => {
  let handle: TestDatabaseHandle;

  beforeAll(async () => {
    handle = await createTestDatabase({ seed: true });
  });

  afterAll(async () => {
    await handle.close();
  });

  it("generates monotonic, valid RFC 9562 UUIDv7 identifiers", () => {
    const ids = Array.from({ length: 20 }, () => generateId());
    for (const id of ids) {
      expect(isUuidV7(id)).toBe(true);
    }
    const sorted = [...ids].sort();
    expect(ids).toEqual(sorted);
    expect(new Set(ids).size).toBe(20);
  });

  it("seeds all 17 built-in system resource types idempotently", async () => {
    const rows = await handle.db
      .select({ slug: schema.resourceTypes.slug, isSystem: schema.resourceTypes.isSystem })
      .from(schema.resourceTypes);

    expect(rows).toHaveLength(SYSTEM_RESOURCE_TYPES.length);
    expect(rows.map((r) => r.slug).sort()).toEqual([...BUILT_IN_RESOURCE_TYPE_SLUGS].sort());
    expect(rows.every((r) => r.isSystem)).toBe(true);

    // Re-running seed must insert zero duplicates
    const insertedAgain = await seedSystemResourceTypes(handle.db);
    expect(insertedAgain).toBe(0);
  });

  it("populates weighted PostgreSQL search_vector via trigger and supports FTS + pg_trgm", async () => {
    const [user] = await handle.db
      .insert(schema.users)
      .values({ name: "Search Tester", email: "search@example.com" })
      .returning();
    const [ws] = await handle.db
      .insert(schema.workspaces)
      .values({ name: "Search WS", slug: "search-ws", type: "personal", ownerId: user!.id })
      .returning();
    const [bookmarkType] = await handle.db
      .select()
      .from(schema.resourceTypes)
      .where(eq(schema.resourceTypes.slug, "bookmark"))
      .limit(1);

    const [created] = await handle.db
      .insert(schema.resources)
      .values({
        workspaceId: ws!.id,
        ownerId: user!.id,
        updatedById: user!.id,
        resourceTypeId: bookmarkType!.id,
        title: "Drizzle ORM Documentation",
        url: "https://orm.drizzle.team/docs/overview",
        domain: "orm.drizzle.team",
        description: "TypeScript SQL toolkit for PostgreSQL",
      })
      .returning();

    const ftsMatches = await handle.db
      .select({ id: schema.resources.id })
      .from(schema.resources)
      .where(
        sql`${schema.resources.searchVector} @@ websearch_to_tsquery('simple', 'drizzle postgresql')`,
      );

    expect(ftsMatches.map((r) => r.id)).toContain(created!.id);

    const trgmMatches = await handle.db
      .select({ id: schema.resources.id })
      .from(schema.resources)
      .where(sql`similarity(${schema.resources.title}, 'Drizzle Document') > 0.2`);

    expect(trgmMatches.map((r) => r.id)).toContain(created!.id);
  });

  it("enforces database-level check constraints and blocks cross-workspace links", async () => {
    const [userA] = await handle.db
      .insert(schema.users)
      .values({ name: "Tenant A", email: "tenant-a@example.com" })
      .returning();
    const [userB] = await handle.db
      .insert(schema.users)
      .values({ name: "Tenant B", email: "tenant-b@example.com" })
      .returning();

    const [wsA] = await handle.db
      .insert(schema.workspaces)
      .values({ name: "Workspace A", slug: "ws-a-isolation", type: "personal", ownerId: userA!.id })
      .returning();
    const [wsB] = await handle.db
      .insert(schema.workspaces)
      .values({ name: "Workspace B", slug: "ws-b-isolation", type: "personal", ownerId: userB!.id })
      .returning();

    const [noteType] = await handle.db
      .select()
      .from(schema.resourceTypes)
      .where(eq(schema.resourceTypes.slug, "note"))
      .limit(1);

    // Check constraint: custom type cannot have null workspaceId
    await expect(
      handle.db.insert(schema.resourceTypes).values({
        workspaceId: null,
        slug: "illegal-custom",
        label: "Illegal",
        isSystem: false,
      }),
    ).rejects.toThrow();

    // Create resources, collection, tag, and custom type in separate workspaces
    const [resourceA] = await handle.db
      .insert(schema.resources)
      .values({
        workspaceId: wsA!.id,
        ownerId: userA!.id,
        updatedById: userA!.id,
        resourceTypeId: noteType!.id,
        title: "Private Note A",
      })
      .returning();

    const [collectionB] = await handle.db
      .insert(schema.collections)
      .values({
        workspaceId: wsB!.id,
        name: "Collection B",
        slug: "collection-b",
        createdById: userB!.id,
      })
      .returning();

    const [tagB] = await handle.db
      .insert(schema.tags)
      .values({
        workspaceId: wsB!.id,
        name: "Tag B",
        slug: "tag-b",
        createdById: userB!.id,
      })
      .returning();

    const [customTypeB] = await handle.db
      .insert(schema.resourceTypes)
      .values({
        workspaceId: wsB!.id,
        slug: "custom-b",
        label: "Custom B",
        isSystem: false,
      })
      .returning();

    const expectPgError = async (promise: Promise<unknown>, pattern: RegExp) => {
      let caught: unknown;
      try {
        await promise;
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeDefined();
      const errObj = caught as { message?: string; cause?: { message?: string } };
      const combined = `${errObj.message ?? ""} ${errObj.cause?.message ?? ""}`;
      expect(combined).toMatch(pattern);
    };

    // Cross-workspace resource-collection link must be blocked by PostgreSQL trigger
    await expectPgError(
      handle.db.insert(schema.resourceCollections).values({
        resourceId: resourceA!.id,
        collectionId: collectionB!.id,
        addedById: userA!.id,
      }),
      /Cross-workspace/i,
    );

    // Cross-workspace resource-tag link must be blocked by PostgreSQL trigger
    await expectPgError(
      handle.db.insert(schema.resourceTags).values({
        resourceId: resourceA!.id,
        tagId: tagB!.id,
      }),
      /Cross-workspace/i,
    );

    // Cross-workspace attachment mismatch must be blocked by PostgreSQL trigger
    await expectPgError(
      handle.db.insert(schema.attachments).values({
        workspaceId: wsB!.id,
        resourceId: resourceA!.id,
        uploadedById: userA!.id,
        storageKey: `${wsB!.id}/test/mismatch.pdf`,
        originalFilename: "mismatch.pdf",
        mimeType: "application/pdf",
        sizeBytes: 128,
        sha256: "abc123",
      }),
      /Attachment workspace mismatch/i,
    );

    // Cross-workspace custom resource type assignment must be blocked by PostgreSQL trigger
    await expectPgError(
      handle.db.insert(schema.resources).values({
        workspaceId: wsA!.id,
        ownerId: userA!.id,
        updatedById: userA!.id,
        resourceTypeId: customTypeB!.id,
        title: "Cross-Type Resource",
      }),
      /another workspace/i,
    );
  });
});
