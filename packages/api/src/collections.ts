import { WorkspaceAuthorizationService } from "@rv/auth";
import { and, asc, eq, generateId, getDatabase, schema, sql, type Database } from "@rv/database";
import type { ActorContext, CollectionDto } from "@rv/types";
import {
  createCollectionSchema,
  updateCollectionSchema,
  type CreateCollectionInput,
  type UpdateCollectionInput,
} from "@rv/validation";
import { ApiServiceError, isPgUniqueViolation } from "./errors";
import { recordAuditLog, recordSyncChange, slugify } from "./workspaces";

function mapCollectionRowToDto(row: schema.CollectionRow, resourceCount: number): CollectionDto {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    parentId: row.parentId,
    name: row.name,
    slug: row.slug,
    description: row.description,
    icon: row.icon,
    color: row.color,
    sortOrder: row.sortOrder,
    resourceCount,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export class CollectionService {
  private readonly authz: WorkspaceAuthorizationService;

  constructor(private readonly db: Database = getDatabase()) {
    this.authz = new WorkspaceAuthorizationService(this.db);
  }

  private async getActiveResourceCounts(workspaceId: string): Promise<Map<string, number>> {
    const rows = await this.db
      .select({
        collectionId: schema.resourceCollections.collectionId,
        count: sql<number>`count(*)::int`,
      })
      .from(schema.resourceCollections)
      .innerJoin(schema.resources, eq(schema.resourceCollections.resourceId, schema.resources.id))
      .where(
        and(
          eq(schema.resources.workspaceId, workspaceId),
          eq(schema.resources.isTrashed, false),
          eq(schema.resources.isArchived, false),
        ),
      )
      .groupBy(schema.resourceCollections.collectionId);

    const counts = new Map<string, number>();
    for (const row of rows) {
      counts.set(row.collectionId, Number(row.count));
    }
    return counts;
  }

  private async getActiveResourceCountForCollection(
    workspaceId: string,
    collectionId: string,
    db: Database = this.db,
  ): Promise<number> {
    const rows = await db
      .select({
        count: sql<number>`count(*)::int`,
      })
      .from(schema.resourceCollections)
      .innerJoin(schema.resources, eq(schema.resourceCollections.resourceId, schema.resources.id))
      .where(
        and(
          eq(schema.resourceCollections.collectionId, collectionId),
          eq(schema.resources.workspaceId, workspaceId),
          eq(schema.resources.isTrashed, false),
          eq(schema.resources.isArchived, false),
        ),
      );

    return Number(rows[0]?.count ?? 0);
  }

  private async assertParentBelongsToWorkspace(
    workspaceId: string,
    parentId: string,
    selfId?: string,
  ): Promise<void> {
    if (selfId && parentId === selfId) {
      throw new ApiServiceError("VALIDATION_ERROR", "A collection cannot be its own parent.");
    }

    let cursor: string | null = parentId;
    const visited = new Set<string>();

    for (let depth = 0; depth < 64 && cursor; depth++) {
      if (visited.has(cursor)) {
        throw new ApiServiceError("VALIDATION_ERROR", "Collection hierarchy cycle detected.");
      }
      visited.add(cursor);

      const rows: Array<{ id: string; parentId: string | null }> = await this.db
        .select({
          id: schema.collections.id,
          parentId: schema.collections.parentId,
        })
        .from(schema.collections)
        .where(
          and(eq(schema.collections.id, cursor), eq(schema.collections.workspaceId, workspaceId)),
        )
        .limit(1);

      const found = rows[0];
      if (!found) {
        if (depth === 0) {
          throw new ApiServiceError("NOT_FOUND", "Parent collection not found in this workspace.");
        }
        break;
      }

      if (selfId && found.parentId === selfId) {
        throw new ApiServiceError(
          "VALIDATION_ERROR",
          "Cannot move a collection into one of its descendants.",
        );
      }

      cursor = found.parentId;
    }
  }

  async list(actor: ActorContext, workspaceId: string): Promise<CollectionDto[]> {
    await this.authz.assertCan(actor, "collections:read", workspaceId);

    const [rows, counts] = await Promise.all([
      this.db
        .select()
        .from(schema.collections)
        .where(eq(schema.collections.workspaceId, workspaceId))
        .orderBy(asc(schema.collections.sortOrder), asc(schema.collections.name)),
      this.getActiveResourceCounts(workspaceId),
    ]);

    return rows.map((row) => mapCollectionRowToDto(row, counts.get(row.id) ?? 0));
  }

  async getById(
    actor: ActorContext,
    workspaceId: string,
    collectionId: string,
  ): Promise<CollectionDto> {
    await this.authz.assertCan(actor, "collections:read", workspaceId);

    const rows = await this.db
      .select()
      .from(schema.collections)
      .where(
        and(
          eq(schema.collections.id, collectionId),
          eq(schema.collections.workspaceId, workspaceId),
        ),
      )
      .limit(1);

    const found = rows[0];
    if (!found) {
      throw new ApiServiceError("NOT_FOUND", "Collection not found.");
    }

    const resourceCount = await this.getActiveResourceCountForCollection(workspaceId, found.id);
    return mapCollectionRowToDto(found, resourceCount);
  }

  async create(
    actor: ActorContext,
    workspaceId: string,
    rawInput: CreateCollectionInput,
  ): Promise<CollectionDto> {
    await this.authz.assertCan(actor, "collections:write", workspaceId);

    const input = createCollectionSchema.parse(rawInput);
    const parentId = input.parentId ?? null;

    if (parentId) {
      await this.assertParentBelongsToWorkspace(workspaceId, parentId);
    }

    const derivedSlug =
      input.slug ?? (slugify(input.name) || `collection-${generateId().slice(-6)}`);

    try {
      const created = await this.db.transaction(async (tx) => {
        const [row] = await tx
          .insert(schema.collections)
          .values({
            workspaceId,
            parentId,
            name: input.name,
            slug: derivedSlug,
            description: input.description ?? null,
            icon: input.icon,
            color: input.color,
            sortOrder: input.sortOrder,
            createdById: actor.userId,
          })
          .returning();

        if (!row) {
          throw new ApiServiceError("INTERNAL_ERROR", "Failed to create collection.");
        }

        await recordSyncChange(tx, {
          workspaceId,
          entityType: "collection",
          entityId: row.id,
          operation: "upsert",
          entityVersion: row.version,
          actorId: actor.userId,
        });

        await recordAuditLog(tx, actor, {
          workspaceId,
          action: "collection.create",
          entityType: "collection",
          entityId: row.id,
          metadata: { name: row.name, slug: row.slug, parentId: row.parentId },
        });

        return row;
      });

      return mapCollectionRowToDto(created, 0);
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        throw new ApiServiceError(
          "CONFLICT",
          `A collection with slug "${derivedSlug}" already exists at this level.`,
        );
      }
      throw error;
    }
  }

  async update(
    actor: ActorContext,
    workspaceId: string,
    collectionId: string,
    rawInput: UpdateCollectionInput,
  ): Promise<CollectionDto> {
    await this.authz.assertCan(actor, "collections:write", workspaceId);

    const input = updateCollectionSchema.parse(rawInput);

    const existingRows = await this.db
      .select()
      .from(schema.collections)
      .where(
        and(
          eq(schema.collections.id, collectionId),
          eq(schema.collections.workspaceId, workspaceId),
        ),
      )
      .limit(1);

    const existing = existingRows[0];
    if (!existing) {
      throw new ApiServiceError("NOT_FOUND", "Collection not found.");
    }

    if (input.parentId !== undefined && input.parentId !== null) {
      await this.assertParentBelongsToWorkspace(workspaceId, input.parentId, collectionId);
    }

    const nextSlug =
      input.slug !== undefined
        ? input.slug
        : input.name !== undefined
          ? slugify(input.name) || existing.slug
          : existing.slug;

    try {
      const updated = await this.db.transaction(async (tx) => {
        const whereConditions = [
          eq(schema.collections.id, collectionId),
          eq(schema.collections.workspaceId, workspaceId),
        ];

        if (input.expectedVersion !== undefined) {
          whereConditions.push(eq(schema.collections.version, input.expectedVersion));
        }

        const updatedRows = await tx
          .update(schema.collections)
          .set({
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.slug !== undefined || input.name !== undefined ? { slug: nextSlug } : {}),
            ...(input.description !== undefined ? { description: input.description } : {}),
            ...(input.parentId !== undefined ? { parentId: input.parentId } : {}),
            ...(input.icon !== undefined ? { icon: input.icon } : {}),
            ...(input.color !== undefined ? { color: input.color } : {}),
            ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
            version: sql`${schema.collections.version} + 1`,
            updatedAt: new Date(),
          })
          .where(and(...whereConditions))
          .returning();

        const row = updatedRows[0];
        if (!row) {
          if (input.expectedVersion !== undefined) {
            const currentRows = await tx
              .select()
              .from(schema.collections)
              .where(
                and(
                  eq(schema.collections.id, collectionId),
                  eq(schema.collections.workspaceId, workspaceId),
                ),
              )
              .limit(1);

            const current = currentRows[0];
            if (current) {
              const count = await this.getActiveResourceCountForCollection(
                workspaceId,
                current.id,
                tx,
              );
              throw new ApiServiceError(
                "VERSION_CONFLICT",
                "Collection was modified by another session. Reload and retry.",
                {
                  expectedVersion: input.expectedVersion,
                  actualVersion: current.version,
                  currentEntity: mapCollectionRowToDto(current, count),
                },
              );
            }
          }
          throw new ApiServiceError("NOT_FOUND", "Collection not found.");
        }

        await recordSyncChange(tx, {
          workspaceId,
          entityType: "collection",
          entityId: row.id,
          operation: "upsert",
          entityVersion: row.version,
          actorId: actor.userId,
        });

        await recordAuditLog(tx, actor, {
          workspaceId,
          action: "collection.update",
          entityType: "collection",
          entityId: row.id,
          metadata: {
            name: row.name,
            slug: row.slug,
            version: row.version,
          },
        });

        return row;
      });

      const resourceCount = await this.getActiveResourceCountForCollection(workspaceId, updated.id);
      return mapCollectionRowToDto(updated, resourceCount);
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        throw new ApiServiceError(
          "CONFLICT",
          `A collection with slug "${nextSlug}" already exists at this level.`,
        );
      }
      throw error;
    }
  }

  async delete(
    actor: ActorContext,
    workspaceId: string,
    collectionId: string,
  ): Promise<{ deletedId: string }> {
    await this.authz.assertCan(actor, "collections:write", workspaceId);

    const deleted = await this.db.transaction(async (tx) => {
      const deletedRows = await tx
        .delete(schema.collections)
        .where(
          and(
            eq(schema.collections.id, collectionId),
            eq(schema.collections.workspaceId, workspaceId),
          ),
        )
        .returning();

      const row = deletedRows[0];
      if (!row) {
        throw new ApiServiceError("NOT_FOUND", "Collection not found.");
      }

      await recordSyncChange(tx, {
        workspaceId,
        entityType: "collection",
        entityId: row.id,
        operation: "delete",
        entityVersion: row.version + 1,
        actorId: actor.userId,
      });

      await recordAuditLog(tx, actor, {
        workspaceId,
        action: "collection.delete",
        entityType: "collection",
        entityId: row.id,
        metadata: { name: row.name, slug: row.slug },
      });

      return row;
    });

    return { deletedId: deleted.id };
  }
}
