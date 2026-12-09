import { AuthError, computeEffectivePermissions, WorkspaceAuthorizationService } from "@rv/auth";
import {
  and,
  asc,
  eq,
  getDatabase,
  gt,
  inArray,
  lt,
  schema,
  sql,
  type Database,
} from "@rv/database";
import type {
  ActorContext,
  CollectionDto,
  ResourceDto,
  SyncChangeDto,
  SyncChangesResponseDto,
  SyncEntityType,
  SyncStateDto,
  TagDto,
} from "@rv/types";
import { syncChangesQuerySchema, type SyncChangesQueryInput } from "@rv/validation";
import { CollectionService } from "./collections";
import { hydrateResources } from "./resources";
import { TagService } from "./tags";

function mapSyncChangeRowToDto(row: schema.SyncChangeRow): SyncChangeDto {
  return {
    seq: row.seq,
    workspaceId: row.workspaceId,
    entityType: row.entityType,
    entityId: row.entityId,
    operation: row.operation,
    entityVersion: row.entityVersion ?? null,
    actorId: row.actorId ?? null,
    occurredAt: row.occurredAt.toISOString(),
  };
}

/**
 * Server-authoritative synchronization service.
 * Exposes workspace-scoped monotonic change sequences (UUIDv7 entity IDs, version counters,
 * and UTC timestamps) so multiple devices and sessions stay consistent and recover cleanly
 * from network interruptions without silently overwriting concurrent edits.
 */
export class SyncService {
  private readonly authz: WorkspaceAuthorizationService;
  private readonly collections: CollectionService;
  private readonly tags: TagService;

  constructor(private readonly db: Database = getDatabase()) {
    this.authz = new WorkspaceAuthorizationService(this.db);
    this.collections = new CollectionService(this.db);
    this.tags = new TagService(this.db);
  }

  private async getSequenceBounds(
    workspaceId: string,
  ): Promise<{ latestSeq: number; oldestSeq: number | null }> {
    const rows = await this.db
      .select({
        latestSeq: sql<string>`coalesce(max(${schema.syncChanges.seq}), 0)::bigint`,
        oldestSeq: sql<string | null>`min(${schema.syncChanges.seq})::bigint`,
      })
      .from(schema.syncChanges)
      .where(eq(schema.syncChanges.workspaceId, workspaceId));

    const row = rows[0];
    return {
      latestSeq: Number(row?.latestSeq ?? 0),
      oldestSeq:
        row?.oldestSeq !== null && row?.oldestSeq !== undefined ? Number(row.oldestSeq) : null,
    };
  }

  async getSyncState(actor: ActorContext, workspaceId: string): Promise<SyncStateDto> {
    await this.authz.assertCan(actor, "resources:read", workspaceId);
    const { latestSeq } = await this.getSequenceBounds(workspaceId);
    return {
      workspaceId,
      latestSeq,
      serverTime: new Date().toISOString(),
    };
  }

  async getChanges(
    actor: ActorContext,
    workspaceId: string,
    rawQuery: SyncChangesQueryInput | Record<string, unknown> = {},
  ): Promise<SyncChangesResponseDto> {
    const membership = await this.authz.assertMembership(actor, workspaceId);
    const effective = computeEffectivePermissions(membership.role, actor.tokenScopes);
    if (!effective.has("resources:read")) {
      throw new AuthError(
        "FORBIDDEN",
        "Missing required permission 'resources:read' in workspace.",
      );
    }
    const canReadCollections = effective.has("collections:read");
    const canReadTags = effective.has("tags:read");
    const allowedEntityTypes: SyncEntityType[] = ["resource"];
    if (canReadCollections) allowedEntityTypes.push("collection");
    if (canReadTags) allowedEntityTypes.push("tag");

    const query = syncChangesQuerySchema.parse(rawQuery);
    const serverTime = new Date().toISOString();

    const { latestSeq: rawLatestSeq, oldestSeq } = await this.getSequenceBounds(workspaceId);

    // Trigger fullResyncRequired when:
    // 1. Client cursor is ahead of server's latestSeq (e.g., database restored from an earlier backup)
    // 2. Client cursor precedes retained sync_changes history (after retention pruning)
    const cursorAheadOfServer = query.since > rawLatestSeq;
    const cursorBehindRetention =
      query.since > 0 && oldestSeq !== null && query.since < oldestSeq - 1;
    const fullResyncRequired = cursorAheadOfServer || cursorBehindRetention;

    if (fullResyncRequired) {
      return {
        workspaceId,
        sinceSeq: query.since,
        latestSeq: rawLatestSeq,
        hasMore: false,
        fullResyncRequired: true,
        serverTime,
        changes: [],
        entities: {
          resources: [],
          collections: [],
          tags: [],
        },
      };
    }

    const rows = await this.db
      .select()
      .from(schema.syncChanges)
      .where(
        and(
          eq(schema.syncChanges.workspaceId, workspaceId),
          gt(schema.syncChanges.seq, query.since),
          inArray(schema.syncChanges.entityType, allowedEntityTypes),
        ),
      )
      .orderBy(asc(schema.syncChanges.seq))
      .limit(query.limit + 1);

    const hasMore = rows.length > query.limit;
    const pageRows = hasMore ? rows.slice(0, query.limit) : rows;
    const changes = pageRows.map(mapSyncChangeRowToDto);
    const latestSeq = Math.max(rawLatestSeq, changes.at(-1)?.seq ?? 0);

    if (!query.includeEntities || changes.length === 0) {
      return {
        workspaceId,
        sinceSeq: query.since,
        latestSeq,
        hasMore,
        fullResyncRequired: false,
        serverTime,
        changes,
        entities: {
          resources: [],
          collections: [],
          tags: [],
        },
      };
    }

    // Track the latest operation per entity so deleted entities aren't unnecessarily hydrated
    const resourceOp = new Map<string, "upsert" | "delete">();
    const collectionOp = new Map<string, "upsert" | "delete">();
    const tagOp = new Map<string, "upsert" | "delete">();

    for (const change of changes) {
      if (change.entityType === "resource") {
        resourceOp.set(change.entityId, change.operation);
      } else if (change.entityType === "collection") {
        collectionOp.set(change.entityId, change.operation);
      } else if (change.entityType === "tag") {
        tagOp.set(change.entityId, change.operation);
      }
    }

    const upsertResourceIds = [...resourceOp.entries()]
      .filter(([, op]) => op === "upsert")
      .map(([id]) => id);
    const upsertCollectionIds = new Set(
      [...collectionOp.entries()].filter(([, op]) => op === "upsert").map(([id]) => id),
    );
    const upsertTagIds = new Set(
      [...tagOp.entries()].filter(([, op]) => op === "upsert").map(([id]) => id),
    );

    const [hydratedResources, hydratedCollections, hydratedTags] = await Promise.all([
      (async (): Promise<ResourceDto[]> => {
        if (upsertResourceIds.length === 0) return [];
        const resourceRows = await this.db
          .select()
          .from(schema.resources)
          .where(
            and(
              eq(schema.resources.workspaceId, workspaceId),
              inArray(schema.resources.id, upsertResourceIds),
            ),
          );
        return hydrateResources(this.db, workspaceId, resourceRows);
      })(),
      (async (): Promise<CollectionDto[]> => {
        if (!canReadCollections || upsertCollectionIds.size === 0) return [];
        const allCols = await this.collections.list(actor, workspaceId);
        return allCols.filter((c) => upsertCollectionIds.has(c.id));
      })(),
      (async (): Promise<TagDto[]> => {
        if (!canReadTags || upsertTagIds.size === 0) return [];
        const allTags = await this.tags.list(actor, workspaceId);
        return allTags.filter((t) => upsertTagIds.has(t.id));
      })(),
    ]);

    return {
      workspaceId,
      sinceSeq: query.since,
      latestSeq,
      hasMore,
      fullResyncRequired: false,
      serverTime,
      changes,
      entities: {
        resources: hydratedResources,
        collections: hydratedCollections,
        tags: hydratedTags,
      },
    };
  }

  /**
   * Prunes old sync_changes entries older than retentionDays (always keeping the latest entry
   * per workspace so latestSeq never regresses to 0).
   */
  async pruneOldChanges(workspaceId: string, retentionDays = 30): Promise<number> {
    const { latestSeq } = await this.getSequenceBounds(workspaceId);
    if (latestSeq <= 1) return 0;

    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
    const deleted = await this.db
      .delete(schema.syncChanges)
      .where(
        and(
          eq(schema.syncChanges.workspaceId, workspaceId),
          lt(schema.syncChanges.occurredAt, cutoff),
          lt(schema.syncChanges.seq, latestSeq),
        ),
      )
      .returning({ seq: schema.syncChanges.seq });

    return deleted.length;
  }
}
