import { AuthError, WorkspaceAuthorizationService } from "@rv/auth";
import {
  and,
  asc,
  eq,
  getDatabase,
  inArray,
  isNull,
  or,
  schema,
  sql,
  type Database,
} from "@rv/database";
import { LocalStorageProvider, type StorageProvider } from "@rv/storage";
import type {
  ActorContext,
  BulkDeleteFailureItemDto,
  BulkDeleteResourcesResultDto,
  CollectionSummaryDto,
  EmptyTrashResultDto,
  ResourceDto,
  TagSummaryDto,
} from "@rv/types";
import {
  bulkDeleteResourcesSchema,
  createResourceSchema,
  MAX_BULK_DELETE_MATCHING,
  toggleArchiveSchema,
  toggleFavoriteSchema,
  updateResourceSchema,
  type BulkDeleteResourcesInput,
  type CreateResourceInput,
  type ToggleArchiveInput,
  type ToggleFavoriteInput,
  type UpdateResourceInput,
} from "@rv/validation";
import { ApiServiceError, isPgCheckViolation } from "./errors";
import { buildResourceFilterWhereClause } from "./resource-filters";
import { mapResourceTypeRowToDto, recordAuditLog, recordSyncChange } from "./workspaces";

const TRACKING_QUERY_PARAMS = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "utm_id",
  "fbclid",
  "gclid",
  "dclid",
  "msclkid",
  "mc_cid",
  "mc_eid",
]);

export interface NormalizedUrlParts {
  readonly url: string;
  readonly normalizedUrl: string;
  readonly domain: string;
}

export function normalizeResourceUrl(rawUrl: string): NormalizedUrlParts {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ApiServiceError(
      "VALIDATION_ERROR",
      "URL must be a valid http:// or https:// address.",
    );
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ApiServiceError("VALIDATION_ERROR", "URL must use http:// or https:// protocol.");
  }

  const protocol = parsed.protocol.toLowerCase();
  const hostname = parsed.hostname.toLowerCase();
  const domain = hostname.replace(/^www\./, "");

  let port = parsed.port;
  if ((protocol === "http:" && port === "80") || (protocol === "https:" && port === "443")) {
    port = "";
  }

  const normalizedPathname = parsed.pathname.replace(/\/+$/, "");

  const keptParams: Array<[string, string]> = [];
  for (const [key, value] of parsed.searchParams.entries()) {
    if (!TRACKING_QUERY_PARAMS.has(key.toLowerCase())) {
      keptParams.push([key, value]);
    }
  }
  keptParams.sort(([aKey, aVal], [bKey, bVal]) =>
    aKey === bKey ? aVal.localeCompare(bVal) : aKey.localeCompare(bKey),
  );

  const queryStr = keptParams.length > 0 ? `?${new URLSearchParams(keptParams).toString()}` : "";
  const hostPort = port ? `${domain}:${port}` : domain;
  const normalizedUrl = `${protocol}//${hostPort}${normalizedPathname}${queryStr}`;

  return {
    url: trimmed,
    normalizedUrl,
    domain,
  };
}

export function extractDomainFromUrl(rawUrl: string): string {
  return normalizeResourceUrl(rawUrl).domain;
}

function sqlStringList(values: readonly string[]) {
  return sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  );
}

export async function hydrateResources(
  db: Database,
  workspaceId: string,
  rows: readonly schema.ResourceRow[],
): Promise<ResourceDto[]> {
  if (rows.length === 0) {
    return [];
  }

  const resourceIds = rows.map((row) => row.id);
  const typeIds = Array.from(new Set(rows.map((row) => row.resourceTypeId)));

  const typeRows = await db
    .select()
    .from(schema.resourceTypes)
    .where(sql`${schema.resourceTypes.id} IN (${sqlStringList(typeIds)})`);

  const collectionLinks = await db
    .select({
      resourceId: schema.resourceCollections.resourceId,
      id: schema.collections.id,
      name: schema.collections.name,
      slug: schema.collections.slug,
      icon: schema.collections.icon,
      color: schema.collections.color,
      sortOrder: schema.collections.sortOrder,
    })
    .from(schema.resourceCollections)
    .innerJoin(
      schema.collections,
      eq(schema.resourceCollections.collectionId, schema.collections.id),
    )
    .where(
      and(
        eq(schema.collections.workspaceId, workspaceId),
        sql`${schema.resourceCollections.resourceId} IN (${sqlStringList(resourceIds)})`,
      ),
    )
    .orderBy(asc(schema.collections.sortOrder), asc(schema.collections.name));

  const tagLinks = await db
    .select({
      resourceId: schema.resourceTags.resourceId,
      id: schema.tags.id,
      name: schema.tags.name,
      slug: schema.tags.slug,
      color: schema.tags.color,
    })
    .from(schema.resourceTags)
    .innerJoin(schema.tags, eq(schema.resourceTags.tagId, schema.tags.id))
    .where(
      and(
        eq(schema.tags.workspaceId, workspaceId),
        sql`${schema.resourceTags.resourceId} IN (${sqlStringList(resourceIds)})`,
      ),
    )
    .orderBy(asc(schema.tags.name));

  const typeMap = new Map(typeRows.map((row) => [row.id, mapResourceTypeRowToDto(row)]));

  const collectionsByResource = new Map<string, CollectionSummaryDto[]>();
  for (const link of collectionLinks) {
    const list = collectionsByResource.get(link.resourceId) ?? [];
    list.push({
      id: link.id,
      name: link.name,
      slug: link.slug,
      icon: link.icon,
      color: link.color,
    });
    collectionsByResource.set(link.resourceId, list);
  }

  const tagsByResource = new Map<string, TagSummaryDto[]>();
  for (const link of tagLinks) {
    const list = tagsByResource.get(link.resourceId) ?? [];
    list.push({
      id: link.id,
      name: link.name,
      slug: link.slug,
      color: link.color,
    });
    tagsByResource.set(link.resourceId, list);
  }

  return rows.map((row) => {
    const resourceType = typeMap.get(row.resourceTypeId);
    if (!resourceType) {
      throw new ApiServiceError(
        "INTERNAL_ERROR",
        `Resource type "${row.resourceTypeId}" could not be loaded.`,
      );
    }

    return {
      id: row.id,
      workspaceId: row.workspaceId,
      ownerId: row.ownerId,
      updatedById: row.updatedById,
      resourceTypeId: row.resourceTypeId,
      resourceType,
      title: row.title,
      url: row.url,
      normalizedUrl: row.normalizedUrl,
      domain: row.domain,
      description: row.description,
      content: row.content,
      faviconUrl: row.faviconUrl,
      thumbnailAttachmentId: row.thumbnailAttachmentId,
      isFavorite: row.isFavorite,
      isArchived: row.isArchived,
      archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
      isTrashed: row.isTrashed,
      trashedAt: row.trashedAt ? row.trashedAt.toISOString() : null,
      version: row.version,
      metadata: row.metadata,
      collections: collectionsByResource.get(row.id) ?? [],
      tags: tagsByResource.get(row.id) ?? [],
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  });
}

export class ResourceService {
  private readonly authz: WorkspaceAuthorizationService;

  constructor(
    private readonly db: Database = getDatabase(),
    private readonly storage: StorageProvider | null = null,
  ) {
    this.authz = new WorkspaceAuthorizationService(this.db);
  }

  private async cleanupAttachmentBlobs(storageKeys: readonly string[]): Promise<void> {
    const uniqueKeys = Array.from(new Set(storageKeys));
    if (uniqueKeys.length === 0) {
      return;
    }
    const stillReferenced = await this.db
      .select({ storageKey: schema.attachments.storageKey })
      .from(schema.attachments)
      .where(inArray(schema.attachments.storageKey, uniqueKeys));
    const referencedSet = new Set(stillReferenced.map((row) => row.storageKey));
    const orphanedKeys = uniqueKeys.filter((key) => !referencedSet.has(key));
    if (orphanedKeys.length === 0) {
      return;
    }
    const provider = this.storage ?? new LocalStorageProvider();
    await Promise.all(orphanedKeys.map((key) => provider.delete(key).catch(() => undefined)));
  }

  private async resolveResourceType(
    workspaceId: string,
    opts: {
      readonly resourceTypeId?: string;
      readonly resourceTypeSlug?: string;
      readonly fallbackSlug: string;
    },
  ): Promise<schema.ResourceTypeRow> {
    if (opts.resourceTypeId) {
      const rows = await this.db
        .select()
        .from(schema.resourceTypes)
        .where(
          and(
            eq(schema.resourceTypes.id, opts.resourceTypeId),
            or(
              isNull(schema.resourceTypes.workspaceId),
              eq(schema.resourceTypes.workspaceId, workspaceId),
            ),
          ),
        )
        .limit(1);

      const found = rows[0];
      if (!found) {
        throw new ApiServiceError("NOT_FOUND", "Resource type not found in this workspace.");
      }
      return found;
    }

    const targetSlug = opts.resourceTypeSlug ?? opts.fallbackSlug;
    const rows = await this.db
      .select()
      .from(schema.resourceTypes)
      .where(
        and(
          eq(schema.resourceTypes.slug, targetSlug),
          or(
            eq(schema.resourceTypes.workspaceId, workspaceId),
            isNull(schema.resourceTypes.workspaceId),
          ),
        ),
      );

    const workspaceCustom = rows.find((row) => row.workspaceId === workspaceId);
    const systemDefault = rows.find((row) => row.isSystem);
    const resolved = workspaceCustom ?? systemDefault;

    if (!resolved) {
      throw new ApiServiceError("VALIDATION_ERROR", `Unknown resource type slug "${targetSlug}".`);
    }

    return resolved;
  }

  private async validateCollectionIds(
    db: Database,
    workspaceId: string,
    collectionIds: readonly string[],
  ): Promise<string[]> {
    const uniqueIds = Array.from(new Set(collectionIds));
    if (uniqueIds.length === 0) {
      return [];
    }

    const found = await db
      .select({ id: schema.collections.id })
      .from(schema.collections)
      .where(
        and(
          eq(schema.collections.workspaceId, workspaceId),
          sql`${schema.collections.id} IN (${sqlStringList(uniqueIds)})`,
        ),
      );

    if (found.length !== uniqueIds.length) {
      throw new ApiServiceError(
        "NOT_FOUND",
        "One or more specified collections were not found in this workspace.",
      );
    }

    return uniqueIds;
  }

  private async validateTagIds(
    db: Database,
    workspaceId: string,
    tagIds: readonly string[],
  ): Promise<string[]> {
    const uniqueIds = Array.from(new Set(tagIds));
    if (uniqueIds.length === 0) {
      return [];
    }

    const found = await db
      .select({ id: schema.tags.id })
      .from(schema.tags)
      .where(
        and(
          eq(schema.tags.workspaceId, workspaceId),
          sql`${schema.tags.id} IN (${sqlStringList(uniqueIds)})`,
        ),
      );

    if (found.length !== uniqueIds.length) {
      throw new ApiServiceError(
        "NOT_FOUND",
        "One or more specified tags were not found in this workspace.",
      );
    }

    return uniqueIds;
  }

  async create(
    actor: ActorContext,
    workspaceId: string,
    rawInput: CreateResourceInput,
  ): Promise<ResourceDto> {
    await this.authz.assertCan(actor, "resources:write", workspaceId);

    const input = createResourceSchema.parse(rawInput);
    const urlParts = input.url ? normalizeResourceUrl(input.url) : null;
    const resolvedType = await this.resolveResourceType(workspaceId, {
      resourceTypeId: input.resourceTypeId,
      resourceTypeSlug: input.resourceTypeSlug,
      fallbackSlug: urlParts ? "bookmark" : "note",
    });

    const contentValue =
      input.content !== undefined ? input.content : input.notes !== undefined ? input.notes : null;

    try {
      const createdRow = await this.db.transaction(async (tx) => {
        const validCollectionIds = await this.validateCollectionIds(
          tx,
          workspaceId,
          input.collectionIds,
        );
        const validTagIds = await this.validateTagIds(tx, workspaceId, input.tagIds);

        const now = new Date();
        const [inserted] = await tx
          .insert(schema.resources)
          .values({
            workspaceId,
            ownerId: actor.userId,
            updatedById: actor.userId,
            resourceTypeId: resolvedType.id,
            title: input.title,
            url: urlParts?.url ?? null,
            normalizedUrl: urlParts?.normalizedUrl ?? null,
            domain: urlParts?.domain ?? null,
            description: input.description ?? null,
            content: contentValue,
            faviconUrl: input.faviconUrl ?? null,
            isFavorite: input.isFavorite,
            isArchived: input.isArchived,
            archivedAt: input.isArchived ? now : null,
            isTrashed: false,
            trashedAt: null,
            version: 1,
            metadata: input.metadata,
            createdAt: now,
            updatedAt: now,
          })
          .returning();

        if (!inserted) {
          throw new ApiServiceError("INTERNAL_ERROR", "Failed to create resource.");
        }

        if (validCollectionIds.length > 0) {
          await tx.insert(schema.resourceCollections).values(
            validCollectionIds.map((collectionId) => ({
              resourceId: inserted.id,
              collectionId,
              addedById: actor.userId,
            })),
          );
        }

        if (validTagIds.length > 0) {
          await tx.insert(schema.resourceTags).values(
            validTagIds.map((tagId) => ({
              resourceId: inserted.id,
              tagId,
            })),
          );
        }

        await recordSyncChange(tx, {
          workspaceId,
          entityType: "resource",
          entityId: inserted.id,
          operation: "upsert",
          entityVersion: inserted.version,
          actorId: actor.userId,
        });

        await recordAuditLog(tx, actor, {
          workspaceId,
          action: "resource.create",
          entityType: "resource",
          entityId: inserted.id,
          metadata: {
            title: inserted.title,
            resourceTypeSlug: resolvedType.slug,
            hasUrl: Boolean(inserted.url),
          },
        });

        return inserted;
      });

      const [hydrated] = await hydrateResources(this.db, workspaceId, [createdRow]);
      if (!hydrated) {
        throw new ApiServiceError("INTERNAL_ERROR", "Failed to load created resource.");
      }
      return hydrated;
    } catch (error) {
      if (isPgCheckViolation(error)) {
        throw new ApiServiceError(
          "VALIDATION_ERROR",
          "Resource violates workspace integrity or validation constraints.",
        );
      }
      throw error;
    }
  }

  async getById(
    actor: ActorContext,
    workspaceId: string,
    resourceId: string,
  ): Promise<ResourceDto> {
    await this.authz.assertCan(actor, "resources:read", workspaceId);

    const rows = await this.db
      .select()
      .from(schema.resources)
      .where(
        and(eq(schema.resources.id, resourceId), eq(schema.resources.workspaceId, workspaceId)),
      )
      .limit(1);

    const found = rows[0];
    if (!found) {
      throw new ApiServiceError("NOT_FOUND", "Resource not found.");
    }

    const [hydrated] = await hydrateResources(this.db, workspaceId, [found]);
    if (!hydrated) {
      throw new ApiServiceError("NOT_FOUND", "Resource not found.");
    }
    return hydrated;
  }

  async update(
    actor: ActorContext,
    workspaceId: string,
    resourceId: string,
    rawInput: UpdateResourceInput,
  ): Promise<ResourceDto> {
    await this.authz.assertCan(actor, "resources:write", workspaceId);

    const input = updateResourceSchema.parse(rawInput);

    let resolvedTypeId: string | undefined;
    if (input.resourceTypeId !== undefined || input.resourceTypeSlug !== undefined) {
      const resolvedType = await this.resolveResourceType(workspaceId, {
        resourceTypeId: input.resourceTypeId,
        resourceTypeSlug: input.resourceTypeSlug,
        fallbackSlug: "bookmark",
      });
      resolvedTypeId = resolvedType.id;
    }

    const urlUpdate =
      input.url === undefined
        ? undefined
        : input.url === null
          ? { url: null, normalizedUrl: null, domain: null }
          : normalizeResourceUrl(input.url);

    const contentUpdate =
      input.content !== undefined
        ? input.content
        : input.notes !== undefined
          ? input.notes
          : undefined;

    const updatedRow = await this.db.transaction(async (tx) => {
      const validCollectionIds =
        input.collectionIds !== undefined
          ? await this.validateCollectionIds(tx, workspaceId, input.collectionIds)
          : undefined;
      const validTagIds =
        input.tagIds !== undefined
          ? await this.validateTagIds(tx, workspaceId, input.tagIds)
          : undefined;

      const now = new Date();
      const updatedRows = await tx
        .update(schema.resources)
        .set({
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(urlUpdate !== undefined
            ? {
                url: urlUpdate.url,
                normalizedUrl: urlUpdate.normalizedUrl,
                domain: urlUpdate.domain,
              }
            : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(contentUpdate !== undefined ? { content: contentUpdate } : {}),
          ...(input.faviconUrl !== undefined ? { faviconUrl: input.faviconUrl } : {}),
          ...(resolvedTypeId !== undefined ? { resourceTypeId: resolvedTypeId } : {}),
          ...(input.isFavorite !== undefined ? { isFavorite: input.isFavorite } : {}),
          ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
          updatedById: actor.userId,
          version: sql`${schema.resources.version} + 1`,
          updatedAt: now,
        })
        .where(
          and(
            eq(schema.resources.id, resourceId),
            eq(schema.resources.workspaceId, workspaceId),
            eq(schema.resources.version, input.expectedVersion),
          ),
        )
        .returning();

      const updated = updatedRows[0];
      if (!updated) {
        const currentRows = await tx
          .select()
          .from(schema.resources)
          .where(
            and(eq(schema.resources.id, resourceId), eq(schema.resources.workspaceId, workspaceId)),
          )
          .limit(1);

        const current = currentRows[0];
        if (!current) {
          throw new ApiServiceError("NOT_FOUND", "Resource not found.");
        }

        const [currentEntity] = await hydrateResources(tx, workspaceId, [current]);
        throw new ApiServiceError(
          "VERSION_CONFLICT",
          "Resource was updated by another session. Reload the latest version before retrying.",
          {
            expectedVersion: input.expectedVersion,
            actualVersion: current.version,
            currentEntity,
          },
        );
      }

      if (validCollectionIds !== undefined) {
        await tx
          .delete(schema.resourceCollections)
          .where(eq(schema.resourceCollections.resourceId, updated.id));

        if (validCollectionIds.length > 0) {
          await tx.insert(schema.resourceCollections).values(
            validCollectionIds.map((collectionId) => ({
              resourceId: updated.id,
              collectionId,
              addedById: actor.userId,
            })),
          );
        }
      }

      if (validTagIds !== undefined) {
        await tx.delete(schema.resourceTags).where(eq(schema.resourceTags.resourceId, updated.id));

        if (validTagIds.length > 0) {
          await tx.insert(schema.resourceTags).values(
            validTagIds.map((tagId) => ({
              resourceId: updated.id,
              tagId,
            })),
          );
        }
      }

      await recordSyncChange(tx, {
        workspaceId,
        entityType: "resource",
        entityId: updated.id,
        operation: "upsert",
        entityVersion: updated.version,
        actorId: actor.userId,
      });

      await recordAuditLog(tx, actor, {
        workspaceId,
        action: "resource.update",
        entityType: "resource",
        entityId: updated.id,
        metadata: {
          version: updated.version,
          title: updated.title,
        },
      });

      return updated;
    });

    const [hydrated] = await hydrateResources(this.db, workspaceId, [updatedRow]);
    if (!hydrated) {
      throw new ApiServiceError("INTERNAL_ERROR", "Failed to load updated resource.");
    }
    return hydrated;
  }

  async toggleFavorite(
    actor: ActorContext,
    workspaceId: string,
    resourceId: string,
    rawInput?: ToggleFavoriteInput,
  ): Promise<ResourceDto> {
    await this.authz.assertCan(actor, "resources:write", workspaceId);

    const input = toggleFavoriteSchema.parse(rawInput ?? {});

    const updatedRow = await this.db.transaction(async (tx) => {
      const existingRows = await tx
        .select()
        .from(schema.resources)
        .where(
          and(eq(schema.resources.id, resourceId), eq(schema.resources.workspaceId, workspaceId)),
        )
        .limit(1);

      const existing = existingRows[0];
      if (!existing) {
        throw new ApiServiceError("NOT_FOUND", "Resource not found.");
      }

      const nextFavorite = input.isFavorite ?? !existing.isFavorite;
      const whereConditions = [
        eq(schema.resources.id, resourceId),
        eq(schema.resources.workspaceId, workspaceId),
      ];
      if (input.expectedVersion !== undefined) {
        whereConditions.push(eq(schema.resources.version, input.expectedVersion));
      }

      const updatedRows = await tx
        .update(schema.resources)
        .set({
          isFavorite: nextFavorite,
          updatedById: actor.userId,
          version: sql`${schema.resources.version} + 1`,
          updatedAt: new Date(),
        })
        .where(and(...whereConditions))
        .returning();

      const updated = updatedRows[0];
      if (!updated) {
        const [currentEntity] = await hydrateResources(tx, workspaceId, [existing]);
        throw new ApiServiceError(
          "VERSION_CONFLICT",
          "Resource version conflict while updating favorite state.",
          {
            expectedVersion: input.expectedVersion,
            actualVersion: existing.version,
            currentEntity,
          },
        );
      }

      await recordSyncChange(tx, {
        workspaceId,
        entityType: "resource",
        entityId: updated.id,
        operation: "upsert",
        entityVersion: updated.version,
        actorId: actor.userId,
      });

      await recordAuditLog(tx, actor, {
        workspaceId,
        action: nextFavorite ? "resource.favorite" : "resource.unfavorite",
        entityType: "resource",
        entityId: updated.id,
        metadata: { isFavorite: nextFavorite, version: updated.version },
      });

      return updated;
    });

    const [hydrated] = await hydrateResources(this.db, workspaceId, [updatedRow]);
    if (!hydrated) {
      throw new ApiServiceError("INTERNAL_ERROR", "Failed to load updated resource.");
    }
    return hydrated;
  }

  async toggleArchive(
    actor: ActorContext,
    workspaceId: string,
    resourceId: string,
    rawInput?: ToggleArchiveInput,
  ): Promise<ResourceDto> {
    await this.authz.assertCan(actor, "resources:write", workspaceId);

    const input = toggleArchiveSchema.parse(rawInput ?? {});

    const updatedRow = await this.db.transaction(async (tx) => {
      const existingRows = await tx
        .select()
        .from(schema.resources)
        .where(
          and(eq(schema.resources.id, resourceId), eq(schema.resources.workspaceId, workspaceId)),
        )
        .limit(1);

      const existing = existingRows[0];
      if (!existing) {
        throw new ApiServiceError("NOT_FOUND", "Resource not found.");
      }

      if (existing.isTrashed) {
        throw new ApiServiceError(
          "CONFLICT",
          "Cannot change archive status of a trashed resource. Restore it from Trash first.",
        );
      }

      const nextArchived = input.isArchived ?? !existing.isArchived;
      const now = new Date();
      const whereConditions = [
        eq(schema.resources.id, resourceId),
        eq(schema.resources.workspaceId, workspaceId),
      ];
      if (input.expectedVersion !== undefined) {
        whereConditions.push(eq(schema.resources.version, input.expectedVersion));
      }

      const updatedRows = await tx
        .update(schema.resources)
        .set({
          isArchived: nextArchived,
          archivedAt: nextArchived ? now : null,
          updatedById: actor.userId,
          version: sql`${schema.resources.version} + 1`,
          updatedAt: now,
        })
        .where(and(...whereConditions))
        .returning();

      const updated = updatedRows[0];
      if (!updated) {
        const [currentEntity] = await hydrateResources(tx, workspaceId, [existing]);
        throw new ApiServiceError(
          "VERSION_CONFLICT",
          "Resource version conflict while updating archive state.",
          {
            expectedVersion: input.expectedVersion,
            actualVersion: existing.version,
            currentEntity,
          },
        );
      }

      await recordSyncChange(tx, {
        workspaceId,
        entityType: "resource",
        entityId: updated.id,
        operation: "upsert",
        entityVersion: updated.version,
        actorId: actor.userId,
      });

      await recordAuditLog(tx, actor, {
        workspaceId,
        action: nextArchived ? "resource.archive" : "resource.unarchive",
        entityType: "resource",
        entityId: updated.id,
        metadata: { isArchived: nextArchived, version: updated.version },
      });

      return updated;
    });

    const [hydrated] = await hydrateResources(this.db, workspaceId, [updatedRow]);
    if (!hydrated) {
      throw new ApiServiceError("INTERNAL_ERROR", "Failed to load updated resource.");
    }
    return hydrated;
  }

  async moveToTrash(
    actor: ActorContext,
    workspaceId: string,
    resourceId: string,
  ): Promise<ResourceDto> {
    await this.authz.assertCan(actor, "resources:write", workspaceId);
    if (actor.tokenScopes && !actor.tokenScopes.includes("resources:delete")) {
      throw new AuthError("FORBIDDEN", "API token lacks required 'resources:delete' scope.");
    }

    const updatedRow = await this.db.transaction(async (tx) => {
      const now = new Date();
      const updatedRows = await tx
        .update(schema.resources)
        .set({
          isTrashed: true,
          trashedAt: now,
          updatedById: actor.userId,
          version: sql`${schema.resources.version} + 1`,
          updatedAt: now,
        })
        .where(
          and(eq(schema.resources.id, resourceId), eq(schema.resources.workspaceId, workspaceId)),
        )
        .returning();

      const updated = updatedRows[0];
      if (!updated) {
        throw new ApiServiceError("NOT_FOUND", "Resource not found.");
      }

      await recordSyncChange(tx, {
        workspaceId,
        entityType: "resource",
        entityId: updated.id,
        operation: "upsert",
        entityVersion: updated.version,
        actorId: actor.userId,
      });

      await recordAuditLog(tx, actor, {
        workspaceId,
        action: "resource.trash",
        entityType: "resource",
        entityId: updated.id,
        metadata: { title: updated.title, version: updated.version },
      });

      return updated;
    });

    const [hydrated] = await hydrateResources(this.db, workspaceId, [updatedRow]);
    if (!hydrated) {
      throw new ApiServiceError("INTERNAL_ERROR", "Failed to load updated resource.");
    }
    return hydrated;
  }

  async restoreFromTrash(
    actor: ActorContext,
    workspaceId: string,
    resourceId: string,
  ): Promise<ResourceDto> {
    await this.authz.assertCan(actor, "resources:write", workspaceId);

    const updatedRow = await this.db.transaction(async (tx) => {
      const existingRows = await tx
        .select()
        .from(schema.resources)
        .where(
          and(eq(schema.resources.id, resourceId), eq(schema.resources.workspaceId, workspaceId)),
        )
        .limit(1);

      const existing = existingRows[0];
      if (!existing) {
        throw new ApiServiceError("NOT_FOUND", "Resource not found.");
      }

      const now = new Date();
      const restoringFromArchive = !existing.isTrashed && existing.isArchived;

      const updatedRows = await tx
        .update(schema.resources)
        .set({
          isTrashed: false,
          trashedAt: null,
          ...(restoringFromArchive ? { isArchived: false, archivedAt: null } : {}),
          updatedById: actor.userId,
          version: sql`${schema.resources.version} + 1`,
          updatedAt: now,
        })
        .where(
          and(eq(schema.resources.id, resourceId), eq(schema.resources.workspaceId, workspaceId)),
        )
        .returning();

      const updated = updatedRows[0];
      if (!updated) {
        throw new ApiServiceError("NOT_FOUND", "Resource not found.");
      }

      await recordSyncChange(tx, {
        workspaceId,
        entityType: "resource",
        entityId: updated.id,
        operation: "upsert",
        entityVersion: updated.version,
        actorId: actor.userId,
      });

      await recordAuditLog(tx, actor, {
        workspaceId,
        action: "resource.restore",
        entityType: "resource",
        entityId: updated.id,
        metadata: {
          title: updated.title,
          restoredFromArchive: restoringFromArchive,
          version: updated.version,
        },
      });

      return updated;
    });

    const [hydrated] = await hydrateResources(this.db, workspaceId, [updatedRow]);
    if (!hydrated) {
      throw new ApiServiceError("INTERNAL_ERROR", "Failed to load restored resource.");
    }
    return hydrated;
  }

  async deletePermanently(
    actor: ActorContext,
    workspaceId: string,
    resourceId: string,
  ): Promise<{ deletedId: string }> {
    await this.authz.assertMembership(actor, workspaceId);

    const existingRows = await this.db
      .select()
      .from(schema.resources)
      .where(
        and(eq(schema.resources.id, resourceId), eq(schema.resources.workspaceId, workspaceId)),
      )
      .limit(1);

    const existing = existingRows[0];
    if (!existing) {
      throw new ApiServiceError("NOT_FOUND", "Resource not found.");
    }

    await this.authz.assertCanDeleteResource(actor, workspaceId, existing.ownerId);

    const attachmentKeys = await this.db.transaction(async (tx) => {
      const attachmentRows = await tx
        .select({ storageKey: schema.attachments.storageKey })
        .from(schema.attachments)
        .where(
          and(
            eq(schema.attachments.workspaceId, workspaceId),
            eq(schema.attachments.resourceId, resourceId),
          ),
        );

      const deletedRows = await tx
        .delete(schema.resources)
        .where(
          and(eq(schema.resources.id, resourceId), eq(schema.resources.workspaceId, workspaceId)),
        )
        .returning({ id: schema.resources.id });

      if (deletedRows.length === 0) {
        throw new ApiServiceError("NOT_FOUND", "Resource not found.");
      }

      await recordSyncChange(tx, {
        workspaceId,
        entityType: "resource",
        entityId: existing.id,
        operation: "delete",
        entityVersion: existing.version + 1,
        actorId: actor.userId,
      });

      await recordAuditLog(tx, actor, {
        workspaceId,
        action: "resource.delete_permanent",
        entityType: "resource",
        entityId: existing.id,
        metadata: {
          title: existing.title,
          wasTrashed: existing.isTrashed,
        },
      });

      return attachmentRows.map((row) => row.storageKey);
    });

    await this.cleanupAttachmentBlobs(attachmentKeys);

    return { deletedId: existing.id };
  }

  async emptyTrash(actor: ActorContext, workspaceId: string): Promise<EmptyTrashResultDto> {
    const membership = await this.authz.assertMembership(actor, workspaceId);

    if (membership.role === "viewer") {
      throw new AuthError("FORBIDDEN", "Viewers do not have permission to empty Trash.");
    }

    if (actor.tokenScopes && !actor.tokenScopes.includes("resources:delete")) {
      throw new AuthError("FORBIDDEN", "API token lacks required 'resources:delete' scope.");
    }

    const canPurgeAll = membership.role === "owner" || membership.role === "admin";

    const { result, attachmentKeys } = await this.db.transaction(async (tx) => {
      const whereClause = canPurgeAll
        ? and(eq(schema.resources.workspaceId, workspaceId), eq(schema.resources.isTrashed, true))
        : and(
            eq(schema.resources.workspaceId, workspaceId),
            eq(schema.resources.isTrashed, true),
            eq(schema.resources.ownerId, actor.userId),
          );

      const candidates = await tx
        .select({ id: schema.resources.id })
        .from(schema.resources)
        .where(whereClause);

      if (candidates.length === 0) {
        return {
          result: { deletedCount: 0, deletedIds: [] as string[] },
          attachmentKeys: [] as string[],
        };
      }

      const candidateIds = candidates.map((row) => row.id);
      const attachmentRows = await tx
        .select({ storageKey: schema.attachments.storageKey })
        .from(schema.attachments)
        .where(
          and(
            eq(schema.attachments.workspaceId, workspaceId),
            inArray(schema.attachments.resourceId, candidateIds),
          ),
        );

      const deletedRows = await tx
        .delete(schema.resources)
        .where(
          and(
            eq(schema.resources.workspaceId, workspaceId),
            inArray(schema.resources.id, candidateIds),
          ),
        )
        .returning({ id: schema.resources.id, version: schema.resources.version });

      if (deletedRows.length === 0) {
        return {
          result: { deletedCount: 0, deletedIds: [] as string[] },
          attachmentKeys: [] as string[],
        };
      }

      const deletedIds = deletedRows.map((row) => row.id);

      await tx.insert(schema.syncChanges).values(
        deletedRows.map((row) => ({
          workspaceId,
          entityType: "resource" as const,
          entityId: row.id,
          operation: "delete" as const,
          entityVersion: row.version + 1,
          actorId: actor.userId,
        })),
      );

      await recordAuditLog(tx, actor, {
        workspaceId,
        action: "resource.empty_trash",
        entityType: "workspace",
        entityId: workspaceId,
        metadata: {
          deletedCount: deletedIds.length,
          deletedIds,
        },
      });

      return {
        result: {
          deletedCount: deletedIds.length,
          deletedIds,
        },
        attachmentKeys: attachmentRows.map((row) => row.storageKey),
      };
    });

    await this.cleanupAttachmentBlobs(attachmentKeys);
    return result;
  }

  async bulkDelete(
    actor: ActorContext,
    workspaceId: string,
    rawInput: BulkDeleteResourcesInput,
  ): Promise<BulkDeleteResourcesResultDto> {
    const membership = await this.authz.assertMembership(actor, workspaceId);

    if (membership.role === "viewer") {
      throw new AuthError("FORBIDDEN", "Viewers do not have permission to delete resources.");
    }

    if (actor.tokenScopes && !actor.tokenScopes.includes("resources:delete")) {
      throw new AuthError("FORBIDDEN", "API token lacks required 'resources:delete' scope.");
    }

    const input = bulkDeleteResourcesSchema.parse(rawInput);
    const mode = input.mode;
    const canDeleteAnyPermanently = membership.role === "owner" || membership.role === "admin";

    const { result, attachmentKeys } = await this.db.transaction(async (tx) => {
      let existingRows: Array<{
        id: string;
        ownerId: string;
        version: number;
      }>;
      let requestedCount: number;
      let truncated = false;
      const failed: BulkDeleteFailureItemDto[] = [];

      if (input.selectAllMatching === true) {
        const { whereClause } = buildResourceFilterWhereClause(workspaceId, input.filter);
        const excludedSet = new Set(input.excludedIds);
        const exclusionCondition =
          excludedSet.size > 0
            ? sql`${schema.resources.id} NOT IN (${sqlStringList(Array.from(excludedSet))})`
            : undefined;
        const combinedWhere = exclusionCondition
          ? and(whereClause, exclusionCondition)
          : whereClause;

        const fetched = await tx
          .select({
            id: schema.resources.id,
            ownerId: schema.resources.ownerId,
            version: schema.resources.version,
          })
          .from(schema.resources)
          .where(combinedWhere)
          .limit(MAX_BULK_DELETE_MATCHING + 1);

        if (fetched.length > MAX_BULK_DELETE_MATCHING) {
          truncated = true;
          existingRows = fetched.slice(0, MAX_BULK_DELETE_MATCHING);
        } else {
          existingRows = fetched;
        }
        requestedCount = existingRows.length;
      } else {
        const uniqueIds = Array.from(new Set(input.ids));
        requestedCount = uniqueIds.length;

        existingRows = await tx
          .select({
            id: schema.resources.id,
            ownerId: schema.resources.ownerId,
            version: schema.resources.version,
          })
          .from(schema.resources)
          .where(
            and(
              eq(schema.resources.workspaceId, workspaceId),
              inArray(schema.resources.id, uniqueIds),
            ),
          );

        const foundIds = new Set(existingRows.map((row) => row.id));
        for (const requestedId of uniqueIds) {
          if (!foundIds.has(requestedId)) {
            failed.push({
              id: requestedId,
              code: "NOT_FOUND",
              message: "Resource not found in this workspace.",
            });
          }
        }
      }

      if (existingRows.length === 0) {
        return {
          result: {
            mode,
            requestedCount,
            deletedCount: 0,
            deletedIds: [] as string[],
            failed,
            ...(truncated ? { truncated: true } : {}),
          },
          attachmentKeys: [] as string[],
        };
      }

      if (mode === "trash") {
        const targetIds = existingRows.map((row) => row.id);
        const now = new Date();
        const trashedRows = await tx
          .update(schema.resources)
          .set({
            isTrashed: true,
            trashedAt: now,
            updatedById: actor.userId,
            version: sql`${schema.resources.version} + 1`,
            updatedAt: now,
          })
          .where(
            and(
              eq(schema.resources.workspaceId, workspaceId),
              inArray(schema.resources.id, targetIds),
            ),
          )
          .returning({ id: schema.resources.id, version: schema.resources.version });

        const deletedIds = trashedRows.map((row) => row.id);
        if (trashedRows.length > 0) {
          await tx.insert(schema.syncChanges).values(
            trashedRows.map((row) => ({
              workspaceId,
              entityType: "resource" as const,
              entityId: row.id,
              operation: "upsert" as const,
              entityVersion: row.version,
              actorId: actor.userId,
            })),
          );

          await recordAuditLog(tx, actor, {
            workspaceId,
            action: "resource.bulk_trash",
            entityType: "workspace",
            entityId: workspaceId,
            metadata: {
              mode,
              requestedCount,
              deletedCount: deletedIds.length,
              failedCount: failed.length,
              selectAllMatching: input.selectAllMatching === true,
              deletedIds: deletedIds.slice(0, 50),
            },
          });
        }

        return {
          result: {
            mode,
            requestedCount,
            deletedCount: deletedIds.length,
            deletedIds,
            failed,
            ...(truncated ? { truncated: true } : {}),
          },
          attachmentKeys: [] as string[],
        };
      }

      // Permanent deletion: Owners & Admins may delete any workspace resource; Editors only their own.
      const authorizedIds: string[] = [];
      for (const row of existingRows) {
        if (canDeleteAnyPermanently || row.ownerId === actor.userId) {
          authorizedIds.push(row.id);
        } else {
          failed.push({
            id: row.id,
            code: "FORBIDDEN",
            message: "You do not have permission to permanently delete this resource.",
          });
        }
      }

      if (authorizedIds.length === 0) {
        return {
          result: {
            mode,
            requestedCount,
            deletedCount: 0,
            deletedIds: [] as string[],
            failed,
            ...(truncated ? { truncated: true } : {}),
          },
          attachmentKeys: [] as string[],
        };
      }

      const attachmentRows = await tx
        .select({ storageKey: schema.attachments.storageKey })
        .from(schema.attachments)
        .where(
          and(
            eq(schema.attachments.workspaceId, workspaceId),
            inArray(schema.attachments.resourceId, authorizedIds),
          ),
        );

      const deletedRows = await tx
        .delete(schema.resources)
        .where(
          and(
            eq(schema.resources.workspaceId, workspaceId),
            inArray(schema.resources.id, authorizedIds),
          ),
        )
        .returning({ id: schema.resources.id, version: schema.resources.version });

      const deletedIds = deletedRows.map((row) => row.id);
      if (deletedRows.length > 0) {
        await tx.insert(schema.syncChanges).values(
          deletedRows.map((row) => ({
            workspaceId,
            entityType: "resource" as const,
            entityId: row.id,
            operation: "delete" as const,
            entityVersion: row.version + 1,
            actorId: actor.userId,
          })),
        );

        await recordAuditLog(tx, actor, {
          workspaceId,
          action: "resource.bulk_delete_permanent",
          entityType: "workspace",
          entityId: workspaceId,
          metadata: {
            mode,
            requestedCount,
            deletedCount: deletedIds.length,
            failedCount: failed.length,
            selectAllMatching: input.selectAllMatching === true,
            deletedIds: deletedIds.slice(0, 50),
          },
        });
      }

      return {
        result: {
          mode,
          requestedCount,
          deletedCount: deletedIds.length,
          deletedIds,
          failed,
          ...(truncated ? { truncated: true } : {}),
        },
        attachmentKeys: attachmentRows.map((row) => row.storageKey),
      };
    });

    if (attachmentKeys.length > 0) {
      await this.cleanupAttachmentBlobs(attachmentKeys);
    }

    return result;
  }
}
