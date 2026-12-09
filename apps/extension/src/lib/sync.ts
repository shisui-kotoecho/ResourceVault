import type { CollectionDto, TagDto } from "@rv/types";
import { ExtensionApiError, redactExtensionSecret, type ExtensionApiClient } from "./api-client";
import { loadExtensionState, updateExtensionSyncCache, type StorageTarget } from "./storage";

const DEFAULT_MAX_DELTA_PAGES = 5;
const DEFAULT_DELTA_PAGE_LIMIT = 100;

export type ExtensionSyncClient = Pick<
  ExtensionApiClient,
  "listCollections" | "listTags" | "getSyncState" | "getSyncChanges"
>;

export interface SyncExtensionOptions {
  readonly client: ExtensionSyncClient;
  readonly storage: StorageTarget;
  readonly workspaceId: string;
  readonly forceFull?: boolean;
  readonly maxPages?: number;
  readonly pageLimit?: number;
}

export interface SyncExtensionResult {
  readonly status: "synced" | "offline" | "unauthorized" | "error";
  readonly latestSeq: number | null;
  readonly collections: readonly CollectionDto[];
  readonly tags: readonly TagDto[];
  readonly fullResyncPerformed: boolean;
  readonly changesApplied: number;
  readonly syncedAt: string | null;
  readonly errorMessage?: string;
}

async function fetchCollectionsRespectingScope(
  client: ExtensionSyncClient,
  workspaceId: string,
): Promise<CollectionDto[]> {
  try {
    return await client.listCollections(workspaceId);
  } catch (error) {
    if (error instanceof ExtensionApiError && error.isForbidden) {
      // PAT may intentionally omit `collections:read`; keep empty list without blocking saving.
      return [];
    }
    throw error;
  }
}

async function fetchTagsRespectingScope(
  client: ExtensionSyncClient,
  workspaceId: string,
): Promise<TagDto[]> {
  try {
    return await client.listTags(workspaceId);
  } catch (error) {
    if (error instanceof ExtensionApiError && error.isForbidden) {
      // PAT may intentionally omit `tags:read`; keep empty list without blocking saving.
      return [];
    }
    throw error;
  }
}

async function performFullSync(
  client: ExtensionSyncClient,
  storage: StorageTarget,
  workspaceId: string,
  knownSyncState?: { readonly latestSeq: number; readonly serverTime: string },
): Promise<SyncExtensionResult> {
  const syncState = knownSyncState ?? (await client.getSyncState(workspaceId));
  const [collections, tags] = await Promise.all([
    fetchCollectionsRespectingScope(client, workspaceId),
    fetchTagsRespectingScope(client, workspaceId),
  ]);

  // Persist collections, tags, and cursor together so `lastSyncSeq` advances ONLY after write succeeds.
  const persisted = await updateExtensionSyncCache(storage, {
    workspaceId,
    lastSyncSeq: syncState.latestSeq,
    lastSyncedAt: syncState.serverTime,
    cachedCollections: collections,
    cachedTags: tags,
  });

  return {
    status: "synced",
    latestSeq: persisted.lastSyncSeq,
    collections: persisted.cachedCollections,
    tags: persisted.cachedTags,
    fullResyncPerformed: true,
    changesApplied: 0,
    syncedAt: persisted.lastSyncedAt,
  };
}

/**
 * Synchronizes extension workspace metadata (collections, tags, and change cursor) against
 * `/api/v1/workspaces/:wsId/sync/state` and `/sync/changes`.
 *
 * - Performs a full sync on initial connection, workspace change, `forceFull`, or `fullResyncRequired: true`.
 * - Drains up to `maxPages` (default 5) incremental delta pages and refreshes collections/tags when dirty.
 * - Gracefully tolerates PATs lacking `collections:read` or `tags:read` (`403`).
 * - Advances `lastSyncSeq` strictly AFTER `storage.local` writes succeed.
 */
export async function syncExtensionWorkspace(
  options: SyncExtensionOptions,
): Promise<SyncExtensionResult> {
  const {
    client,
    storage,
    workspaceId,
    forceFull = false,
    maxPages = DEFAULT_MAX_DELTA_PAGES,
    pageLimit = DEFAULT_DELTA_PAGE_LIMIT,
  } = options;

  const state = await loadExtensionState(storage);

  try {
    const needsFullSync =
      forceFull || state.lastSyncSeq === null || state.workspaceId !== workspaceId;

    if (needsFullSync) {
      return await performFullSync(client, storage, workspaceId);
    }

    let cursor = state.lastSyncSeq;
    let latestSeq = state.lastSyncSeq;
    let serverTime = new Date().toISOString();
    let collectionsDirty = false;
    let tagsDirty = false;
    let changesApplied = 0;
    let reachedEnd = true;

    const boundedMaxPages = Math.max(1, Math.trunc(maxPages));
    for (let page = 0; page < boundedMaxPages; page += 1) {
      const delta = await client.getSyncChanges(workspaceId, {
        since: cursor,
        limit: pageLimit,
        includeEntities: false,
      });

      serverTime = delta.serverTime;

      if (delta.fullResyncRequired) {
        return await performFullSync(client, storage, workspaceId, {
          latestSeq: delta.latestSeq,
          serverTime: delta.serverTime,
        });
      }

      changesApplied += delta.changes.length;
      latestSeq = Math.max(latestSeq, delta.latestSeq);

      for (const change of delta.changes) {
        if (change.entityType === "collection") {
          collectionsDirty = true;
        } else if (change.entityType === "tag") {
          tagsDirty = true;
        }
      }

      if (delta.entities?.collections && delta.entities.collections.length > 0) {
        collectionsDirty = true;
      }
      if (delta.entities?.tags && delta.entities.tags.length > 0) {
        tagsDirty = true;
      }

      if (delta.hasMore && delta.changes.length > 0) {
        const lastChange = delta.changes[delta.changes.length - 1];
        if (lastChange && lastChange.seq > cursor) {
          cursor = lastChange.seq;
          reachedEnd = false;
          continue;
        }
      }

      reachedEnd = !delta.hasMore;
      break;
    }

    const [collections, tags] = await Promise.all([
      collectionsDirty
        ? fetchCollectionsRespectingScope(client, workspaceId)
        : Promise.resolve([...state.cachedCollections]),
      tagsDirty
        ? fetchTagsRespectingScope(client, workspaceId)
        : Promise.resolve([...state.cachedTags]),
    ]);

    // If more pages remain beyond `maxPages`, only advance cursor to the last processed seq.
    const nextSeq = reachedEnd ? latestSeq : cursor;

    const persisted = await updateExtensionSyncCache(storage, {
      workspaceId,
      lastSyncSeq: nextSeq,
      lastSyncedAt: serverTime,
      cachedCollections: collections,
      cachedTags: tags,
    });

    return {
      status: "synced",
      latestSeq: persisted.lastSyncSeq,
      collections: persisted.cachedCollections,
      tags: persisted.cachedTags,
      fullResyncPerformed: false,
      changesApplied,
      syncedAt: persisted.lastSyncedAt,
    };
  } catch (error) {
    if (error instanceof ExtensionApiError) {
      if (error.isUnauthorized) {
        return {
          status: "unauthorized",
          latestSeq: state.lastSyncSeq,
          collections: state.cachedCollections,
          tags: state.cachedTags,
          fullResyncPerformed: false,
          changesApplied: 0,
          syncedAt: state.lastSyncedAt,
          errorMessage: error.message,
        };
      }

      if (error.isOffline) {
        return {
          status: "offline",
          latestSeq: state.lastSyncSeq,
          collections: state.cachedCollections,
          tags: state.cachedTags,
          fullResyncPerformed: false,
          changesApplied: 0,
          syncedAt: state.lastSyncedAt,
          errorMessage: error.message,
        };
      }

      return {
        status: "error",
        latestSeq: state.lastSyncSeq,
        collections: state.cachedCollections,
        tags: state.cachedTags,
        fullResyncPerformed: false,
        changesApplied: 0,
        syncedAt: state.lastSyncedAt,
        errorMessage: error.message,
      };
    }

    const message = redactExtensionSecret(
      error instanceof Error ? error.message : "Unexpected synchronization error.",
      state.apiToken ?? undefined,
    );

    return {
      status: error instanceof TypeError ? "offline" : "error",
      latestSeq: state.lastSyncSeq,
      collections: state.cachedCollections,
      tags: state.cachedTags,
      fullResyncPerformed: false,
      changesApplied: 0,
      syncedAt: state.lastSyncedAt,
      errorMessage: message,
    };
  }
}
