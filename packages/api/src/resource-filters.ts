import { and, eq, schema, sql } from "@rv/database";
import type { BulkDeleteFilter } from "@rv/validation";

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

function sqlStringList(values: readonly string[]) {
  return sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  );
}

export function buildResourceFilterWhereClause(workspaceId: string, query: BulkDeleteFilter) {
  const conditions = [eq(schema.resources.workspaceId, workspaceId)];

  switch (query.view) {
    case "all":
      conditions.push(
        eq(schema.resources.isTrashed, false),
        eq(schema.resources.isArchived, false),
      );
      break;
    case "favorites":
      conditions.push(eq(schema.resources.isTrashed, false), eq(schema.resources.isFavorite, true));
      break;
    case "archive":
      conditions.push(eq(schema.resources.isTrashed, false), eq(schema.resources.isArchived, true));
      break;
    case "trash":
      conditions.push(eq(schema.resources.isTrashed, true));
      break;
  }

  if (query.collectionId) {
    conditions.push(
      sql`EXISTS (
        SELECT 1
        FROM ${schema.resourceCollections} rc
        WHERE rc.resource_id = ${schema.resources.id}
          AND rc.collection_id = ${query.collectionId}
      )`,
    );
  }

  for (const tagId of query.tagIds) {
    conditions.push(
      sql`EXISTS (
        SELECT 1
        FROM ${schema.resourceTags} rt
        WHERE rt.resource_id = ${schema.resources.id}
          AND rt.tag_id = ${tagId}
      )`,
    );
  }

  if (query.resourceTypes.length > 0) {
    const typesSql = sqlStringList(query.resourceTypes);
    conditions.push(
      sql`EXISTS (
        SELECT 1
        FROM ${schema.resourceTypes} rtype
        WHERE rtype.id = ${schema.resources.resourceTypeId}
          AND (rtype.slug IN (${typesSql}) OR rtype.id IN (${typesSql}))
      )`,
    );
  }

  if (query.domain) {
    const normalizedDomain = query.domain.replace(/^www\./, "");
    const subdomainLike = `%.${escapeLikePattern(normalizedDomain)}`;
    conditions.push(
      sql`(lower(coalesce(${schema.resources.domain}, '')) = ${normalizedDomain} OR lower(coalesce(${schema.resources.domain}, '')) ILIKE ${subdomainLike} ESCAPE '\\')`,
    );
  }

  const searchTerm = query.q;
  const likePattern = searchTerm ? `%${escapeLikePattern(searchTerm)}%` : null;

  if (searchTerm && likePattern) {
    conditions.push(
      sql`(
        ${schema.resources.searchVector} @@ websearch_to_tsquery('simple', ${searchTerm})
        OR similarity(${schema.resources.title}, ${searchTerm}) >= 0.2
        OR ${schema.resources.title} ILIKE ${likePattern} ESCAPE '\\'
        OR coalesce(${schema.resources.domain}, '') ILIKE ${likePattern} ESCAPE '\\'
        OR coalesce(${schema.resources.description}, '') ILIKE ${likePattern} ESCAPE '\\'
        OR EXISTS (
          SELECT 1
          FROM ${schema.resourceTags} rt
          INNER JOIN ${schema.tags} t ON t.id = rt.tag_id
          WHERE rt.resource_id = ${schema.resources.id}
            AND t.workspace_id = ${workspaceId}
            AND (t.name ILIKE ${likePattern} ESCAPE '\\' OR t.slug ILIKE ${likePattern} ESCAPE '\\')
        )
      )`,
    );
  }

  return {
    whereClause: and(...conditions),
    searchTerm,
    likePattern,
  };
}
