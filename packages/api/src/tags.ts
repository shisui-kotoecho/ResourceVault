import { WorkspaceAuthorizationService } from "@rv/auth";
import { and, asc, eq, getDatabase, schema, sql, type Database } from "@rv/database";
import type { ActorContext, TagDto } from "@rv/types";
import {
  createTagSchema,
  updateTagSchema,
  type CreateTagInput,
  type UpdateTagInput,
} from "@rv/validation";
import { ApiServiceError, isPgUniqueViolation } from "./errors";
import { recordAuditLog, recordSyncChange, slugify } from "./workspaces";

export function normalizeTagSlug(name: string): string {
  const slug = slugify(name, 60);
  if (!slug) {
    throw new ApiServiceError(
      "VALIDATION_ERROR",
      "Tag name must contain at least one alphanumeric character.",
    );
  }
  return slug;
}

function mapTagRowToDto(row: schema.TagRow, resourceCount: number): TagDto {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    name: row.name,
    slug: row.slug,
    color: row.color,
    resourceCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export class TagService {
  private readonly authz: WorkspaceAuthorizationService;

  constructor(private readonly db: Database = getDatabase()) {
    this.authz = new WorkspaceAuthorizationService(this.db);
  }

  private async getActiveResourceCounts(workspaceId: string): Promise<Map<string, number>> {
    const rows = await this.db
      .select({
        tagId: schema.resourceTags.tagId,
        count: sql<number>`count(*)::int`,
      })
      .from(schema.resourceTags)
      .innerJoin(schema.resources, eq(schema.resourceTags.resourceId, schema.resources.id))
      .where(
        and(
          eq(schema.resources.workspaceId, workspaceId),
          eq(schema.resources.isTrashed, false),
          eq(schema.resources.isArchived, false),
        ),
      )
      .groupBy(schema.resourceTags.tagId);

    const counts = new Map<string, number>();
    for (const row of rows) {
      counts.set(row.tagId, Number(row.count));
    }
    return counts;
  }

  private async getActiveResourceCountForTag(workspaceId: string, tagId: string): Promise<number> {
    const rows = await this.db
      .select({
        count: sql<number>`count(*)::int`,
      })
      .from(schema.resourceTags)
      .innerJoin(schema.resources, eq(schema.resourceTags.resourceId, schema.resources.id))
      .where(
        and(
          eq(schema.resourceTags.tagId, tagId),
          eq(schema.resources.workspaceId, workspaceId),
          eq(schema.resources.isTrashed, false),
          eq(schema.resources.isArchived, false),
        ),
      );

    return Number(rows[0]?.count ?? 0);
  }

  async list(actor: ActorContext, workspaceId: string): Promise<TagDto[]> {
    await this.authz.assertCan(actor, "tags:read", workspaceId);

    const [rows, counts] = await Promise.all([
      this.db
        .select()
        .from(schema.tags)
        .where(eq(schema.tags.workspaceId, workspaceId))
        .orderBy(asc(schema.tags.name)),
      this.getActiveResourceCounts(workspaceId),
    ]);

    return rows.map((row) => mapTagRowToDto(row, counts.get(row.id) ?? 0));
  }

  async getById(actor: ActorContext, workspaceId: string, tagId: string): Promise<TagDto> {
    await this.authz.assertCan(actor, "tags:read", workspaceId);

    const rows = await this.db
      .select()
      .from(schema.tags)
      .where(and(eq(schema.tags.id, tagId), eq(schema.tags.workspaceId, workspaceId)))
      .limit(1);

    const found = rows[0];
    if (!found) {
      throw new ApiServiceError("NOT_FOUND", "Tag not found.");
    }

    const resourceCount = await this.getActiveResourceCountForTag(workspaceId, found.id);
    return mapTagRowToDto(found, resourceCount);
  }

  async create(
    actor: ActorContext,
    workspaceId: string,
    rawInput: CreateTagInput,
  ): Promise<TagDto> {
    await this.authz.assertCan(actor, "tags:write", workspaceId);

    const input = createTagSchema.parse(rawInput);
    const slug = normalizeTagSlug(input.name);

    try {
      const created = await this.db.transaction(async (tx) => {
        const [row] = await tx
          .insert(schema.tags)
          .values({
            workspaceId,
            name: input.name,
            slug,
            color: input.color,
            createdById: actor.userId,
          })
          .returning();

        if (!row) {
          throw new ApiServiceError("INTERNAL_ERROR", "Failed to create tag.");
        }

        await recordSyncChange(tx, {
          workspaceId,
          entityType: "tag",
          entityId: row.id,
          operation: "upsert",
          entityVersion: 1,
          actorId: actor.userId,
        });

        await recordAuditLog(tx, actor, {
          workspaceId,
          action: "tag.create",
          entityType: "tag",
          entityId: row.id,
          metadata: { name: row.name, slug: row.slug, color: row.color },
        });

        return row;
      });

      return mapTagRowToDto(created, 0);
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        throw new ApiServiceError(
          "CONFLICT",
          `Tag "${input.name}" (slug "${slug}") already exists in this workspace.`,
        );
      }
      throw error;
    }
  }

  async update(
    actor: ActorContext,
    workspaceId: string,
    tagId: string,
    rawInput: UpdateTagInput,
  ): Promise<TagDto> {
    await this.authz.assertCan(actor, "tags:write", workspaceId);

    const input = updateTagSchema.parse(rawInput);
    const nextSlug = input.name !== undefined ? normalizeTagSlug(input.name) : undefined;

    try {
      const updated = await this.db.transaction(async (tx) => {
        const updatedRows = await tx
          .update(schema.tags)
          .set({
            ...(input.name !== undefined ? { name: input.name, slug: nextSlug } : {}),
            ...(input.color !== undefined ? { color: input.color } : {}),
            updatedAt: new Date(),
          })
          .where(and(eq(schema.tags.id, tagId), eq(schema.tags.workspaceId, workspaceId)))
          .returning();

        const row = updatedRows[0];
        if (!row) {
          throw new ApiServiceError("NOT_FOUND", "Tag not found.");
        }

        await recordSyncChange(tx, {
          workspaceId,
          entityType: "tag",
          entityId: row.id,
          operation: "upsert",
          actorId: actor.userId,
        });

        await recordAuditLog(tx, actor, {
          workspaceId,
          action: "tag.update",
          entityType: "tag",
          entityId: row.id,
          metadata: { name: row.name, slug: row.slug, color: row.color },
        });

        return row;
      });

      const resourceCount = await this.getActiveResourceCountForTag(workspaceId, updated.id);
      return mapTagRowToDto(updated, resourceCount);
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        throw new ApiServiceError(
          "CONFLICT",
          `A tag with slug "${nextSlug ?? ""}" already exists in this workspace.`,
        );
      }
      throw error;
    }
  }

  async delete(
    actor: ActorContext,
    workspaceId: string,
    tagId: string,
  ): Promise<{ deletedId: string }> {
    await this.authz.assertCan(actor, "tags:write", workspaceId);

    const deleted = await this.db.transaction(async (tx) => {
      const deletedRows = await tx
        .delete(schema.tags)
        .where(and(eq(schema.tags.id, tagId), eq(schema.tags.workspaceId, workspaceId)))
        .returning();

      const row = deletedRows[0];
      if (!row) {
        throw new ApiServiceError("NOT_FOUND", "Tag not found.");
      }

      await recordSyncChange(tx, {
        workspaceId,
        entityType: "tag",
        entityId: row.id,
        operation: "delete",
        actorId: actor.userId,
      });

      await recordAuditLog(tx, actor, {
        workspaceId,
        action: "tag.delete",
        entityType: "tag",
        entityId: row.id,
        metadata: { name: row.name, slug: row.slug },
      });

      return row;
    });

    return { deletedId: deleted.id };
  }
}
