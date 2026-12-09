import { WorkspaceAuthorizationService } from "@rv/auth";
import { and, asc, desc, eq, getDatabase, schema, sql, type Database } from "@rv/database";
import type { ActorContext, ResourceSearchResultDto, WorkspaceStatsDto } from "@rv/types";
import { resourceListQuerySchema, type ResourceListQueryInput } from "@rv/validation";
import { ApiServiceError } from "./errors";
import { buildResourceFilterWhereClause } from "./resource-filters";
import { hydrateResources } from "./resources";

const MAX_CURSOR_OFFSET = 1_000_000;

function encodeOffsetCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ o: offset }), "utf8").toString("base64url");
}

function decodeOffsetCursor(cursor: string): number {
  try {
    const decoded = Buffer.from(cursor, "base64url").toString("utf8");
    const parsed = JSON.parse(decoded) as { o?: unknown };
    if (
      typeof parsed.o === "number" &&
      Number.isInteger(parsed.o) &&
      parsed.o >= 0 &&
      parsed.o <= MAX_CURSOR_OFFSET
    ) {
      return parsed.o;
    }
  } catch {
    // Fall through to validation error below.
  }
  throw new ApiServiceError("VALIDATION_ERROR", "Invalid pagination cursor.");
}

export class SearchService {
  private readonly authz: WorkspaceAuthorizationService;

  constructor(private readonly db: Database = getDatabase()) {
    this.authz = new WorkspaceAuthorizationService(this.db);
  }

  async searchResources(
    actor: ActorContext,
    workspaceId: string,
    rawQuery?: ResourceListQueryInput,
  ): Promise<ResourceSearchResultDto> {
    await this.authz.assertCan(actor, "resources:read", workspaceId);

    const query = resourceListQuerySchema.parse(rawQuery ?? {});
    const offset = query.cursor ? decodeOffsetCursor(query.cursor) : 0;

    const { whereClause, searchTerm, likePattern } = buildResourceFilterWhereClause(
      workspaceId,
      query,
    );

    const relevanceScore =
      searchTerm && likePattern
        ? sql<number>`(
            ts_rank_cd(coalesce(${schema.resources.searchVector}, ''::tsvector), websearch_to_tsquery('simple', ${searchTerm})) * 2.0
            + similarity(${schema.resources.title}, ${searchTerm})
            + CASE WHEN ${schema.resources.title} ILIKE ${likePattern} ESCAPE '\\' THEN 0.5 ELSE 0 END
          )`
        : null;

    const countRows = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(schema.resources)
      .where(whereClause);

    const totalCount = Number(countRows[0]?.count ?? 0);

    let fetchedRows: schema.ResourceRow[];

    if (query.sort === "type_asc") {
      const joinedRows = await this.db
        .select({ resource: schema.resources })
        .from(schema.resources)
        .innerJoin(
          schema.resourceTypes,
          eq(schema.resources.resourceTypeId, schema.resourceTypes.id),
        )
        .where(whereClause)
        .orderBy(
          asc(schema.resourceTypes.label),
          desc(schema.resources.createdAt),
          desc(schema.resources.id),
        )
        .limit(query.limit + 1)
        .offset(offset);

      fetchedRows = joinedRows.map((entry) => entry.resource);
    } else {
      const orderByClauses = (() => {
        switch (query.sort) {
          case "date_asc":
            return [asc(schema.resources.createdAt), asc(schema.resources.id)];
          case "title_asc":
            return [sql`lower(${schema.resources.title}) ASC`, asc(schema.resources.id)];
          case "favorites_first":
            return [
              desc(schema.resources.isFavorite),
              desc(schema.resources.createdAt),
              desc(schema.resources.id),
            ];
          case "relevance":
            if (relevanceScore) {
              return [
                desc(relevanceScore),
                desc(schema.resources.updatedAt),
                desc(schema.resources.id),
              ];
            }
            return [desc(schema.resources.createdAt), desc(schema.resources.id)];
          case "date_desc":
          default:
            return [desc(schema.resources.createdAt), desc(schema.resources.id)];
        }
      })();

      fetchedRows = await this.db
        .select()
        .from(schema.resources)
        .where(whereClause)
        .orderBy(...orderByClauses)
        .limit(query.limit + 1)
        .offset(offset);
    }

    const hasMore = fetchedRows.length > query.limit;
    const pageRows = hasMore ? fetchedRows.slice(0, query.limit) : fetchedRows;
    const items = await hydrateResources(this.db, workspaceId, pageRows);

    return {
      items,
      nextCursor: hasMore ? encodeOffsetCursor(offset + query.limit) : null,
      totalCount,
    };
  }

  async getWorkspaceStats(actor: ActorContext, workspaceId: string): Promise<WorkspaceStatsDto> {
    await this.authz.assertCan(actor, "resources:read", workspaceId);

    const [resourceStatsRows, collectionCountRows, tagsUsedRows] = await Promise.all([
      this.db
        .select({
          totalResources: sql<number>`count(*) FILTER (WHERE ${schema.resources.isTrashed} = false AND ${schema.resources.isArchived} = false)::int`,
          favoritesCount: sql<number>`count(*) FILTER (WHERE ${schema.resources.isTrashed} = false AND ${schema.resources.isFavorite} = true)::int`,
          archivedCount: sql<number>`count(*) FILTER (WHERE ${schema.resources.isTrashed} = false AND ${schema.resources.isArchived} = true)::int`,
          trashedCount: sql<number>`count(*) FILTER (WHERE ${schema.resources.isTrashed} = true)::int`,
        })
        .from(schema.resources)
        .where(eq(schema.resources.workspaceId, workspaceId)),
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(schema.collections)
        .where(eq(schema.collections.workspaceId, workspaceId)),
      this.db
        .select({
          count: sql<number>`count(DISTINCT ${schema.resourceTags.tagId})::int`,
        })
        .from(schema.resourceTags)
        .innerJoin(schema.resources, eq(schema.resourceTags.resourceId, schema.resources.id))
        .where(
          and(
            eq(schema.resources.workspaceId, workspaceId),
            eq(schema.resources.isTrashed, false),
            eq(schema.resources.isArchived, false),
          ),
        ),
    ]);

    const stats = resourceStatsRows[0];

    return {
      totalResources: Number(stats?.totalResources ?? 0),
      favoritesCount: Number(stats?.favoritesCount ?? 0),
      collectionsCount: Number(collectionCountRows[0]?.count ?? 0),
      tagsUsedCount: Number(tagsUsedRows[0]?.count ?? 0),
      archivedCount: Number(stats?.archivedCount ?? 0),
      trashedCount: Number(stats?.trashedCount ?? 0),
    };
  }
}
