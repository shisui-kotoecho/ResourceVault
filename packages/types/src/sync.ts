import type { CollectionDto, ResourceDto, TagDto } from "./domain";

export const SYNC_ENTITY_TYPES = ["resource", "collection", "tag", "attachment"] as const;
export type SyncEntityType = (typeof SYNC_ENTITY_TYPES)[number];

export const SYNC_OPERATIONS = ["upsert", "delete"] as const;
export type SyncOperation = (typeof SYNC_OPERATIONS)[number];

export interface SyncChangeDto {
  readonly seq: number;
  readonly workspaceId: string;
  readonly entityType: SyncEntityType;
  readonly entityId: string;
  readonly operation: SyncOperation;
  readonly entityVersion: number | null;
  readonly actorId: string | null;
  readonly occurredAt: string;
}

export interface SyncStateDto {
  readonly workspaceId: string;
  readonly latestSeq: number;
  readonly serverTime: string;
}

export interface SyncEntitiesBundleDto {
  readonly resources: readonly ResourceDto[];
  readonly collections: readonly CollectionDto[];
  readonly tags: readonly TagDto[];
}

export interface SyncChangesResponseDto {
  readonly workspaceId: string;
  readonly sinceSeq: number;
  readonly latestSeq: number;
  readonly hasMore: boolean;
  readonly fullResyncRequired: boolean;
  readonly serverTime: string;
  readonly changes: readonly SyncChangeDto[];
  readonly entities: SyncEntitiesBundleDto;
}
