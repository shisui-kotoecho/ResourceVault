export const BUILT_IN_RESOURCE_TYPE_SLUGS = [
  "website",
  "bookmark",
  "video",
  "course",
  "tutorial",
  "article",
  "documentation",
  "github_repository",
  "software_tool",
  "ai_tool",
  "pdf",
  "file",
  "image",
  "note",
  "idea",
  "job",
  "opportunity",
] as const;

export type BuiltInResourceTypeSlug = (typeof BUILT_IN_RESOURCE_TYPE_SLUGS)[number];

export const WORKSPACE_ROLES = ["owner", "admin", "editor", "viewer"] as const;
export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];

export const PERMISSION_SCOPES = [
  "resources:read",
  "resources:write",
  "resources:delete",
  "collections:read",
  "collections:write",
  "tags:read",
  "tags:write",
  "export:read",
  "workspace:admin",
] as const;
export type PermissionScope = (typeof PERMISSION_SCOPES)[number];

export const ACTOR_CHANNELS = ["web", "api_token", "mcp", "extension", "system"] as const;
export type ActorChannel = (typeof ACTOR_CHANNELS)[number];

export const SYNC_STATUSES = ["synced", "syncing", "offline", "error", "conflict"] as const;
export type SyncStatus = (typeof SYNC_STATUSES)[number];

export interface ActorContext {
  readonly userId: string;
  readonly email: string;
  readonly authMethod: "session" | "api_token";
  readonly channel: ActorChannel;
  readonly apiTokenId?: string;
  readonly tokenWorkspaceId?: string;
  readonly tokenScopes?: readonly PermissionScope[];
  readonly ipAddress?: string;
  readonly userAgent?: string;
}

export interface ApiPaginationMeta {
  readonly nextCursor?: string | null;
  readonly totalCount?: number;
  readonly latestSyncSeq?: number;
}

export interface ApiSuccessEnvelope<T> {
  readonly data: T;
  readonly meta?: ApiPaginationMeta;
}

export interface ApiErrorEnvelope {
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly details?: unknown;
    readonly requestId: string;
  };
}

export type DatabaseHealthState = "connected" | "unreachable" | "unconfigured";
export type StorageHealthState = "ok" | "unreachable";

export interface HealthReport {
  readonly status: "ok" | "degraded";
  readonly service: "resourcevault";
  readonly version: string;
  readonly timestamp: string;
  readonly checks: {
    readonly app: "ok";
    readonly database: {
      readonly status: DatabaseHealthState;
      readonly latencyMs?: number;
    };
    readonly storage?: {
      readonly status: StorageHealthState;
      readonly provider: string;
    };
  };
}

export {
  BUILT_IN_AVATAR_IDS,
  BUILT_IN_AVATAR_PRESETS,
  RESOURCE_SORT_OPTIONS,
  RESOURCE_VIEWS,
  TAG_TONES,
  WORKSPACE_TYPES,
  type AttachmentDto,
  type AttachmentKind,
  type AuditLogEntryDto,
  type AvatarType,
  type BuiltInAvatarId,
  type BuiltInAvatarPreset,
  type BulkDeleteFailureItemDto,
  type BulkDeleteFailureReason,
  type BulkDeleteMode,
  type BulkDeleteResourcesResultDto,
  type CollectionDto,
  type CollectionSummaryDto,
  type EmailChangeRequestResultDto,
  type EmptyTrashResultDto,
  type FetchedUrlMetadataDto,
  type ResourceDto,
  type ResourceListQueryDto,
  type ResourceSearchResultDto,
  type ResourceSortOption,
  type ResourceTypeDto,
  type ResourceView,
  type TagDto,
  type TagSummaryDto,
  type TagTone,
  type UserProfileDto,
  type UserSettingsDto,
  type WorkspaceDto,
  type WorkspaceMemberDto,
  type WorkspaceStatsDto,
  type WorkspaceType,
} from "./domain";

export { API_ERROR_CODES, type ApiErrorCode, type VersionConflictDetails } from "./errors";

export {
  ALL_IMPORT_FORMATS,
  DUPLICATE_POLICIES,
  IMPORT_EXPORT_FORMATS,
  IMPORT_MODES,
  IMPORT_ONLY_FORMATS,
  type DuplicatePolicy,
  type ExportWorkspaceOptionsDto,
  type ExportWorkspaceResultDto,
  type ImportErrorItemDto,
  type ImportExecuteResultDto,
  type ImportExportFormat,
  type ImportFormat,
  type ImportMode,
  type ImportOnlyFormat,
  type ImportPayloadDto,
  type ImportPreviewItemDto,
  type ImportPreviewResultDto,
  type ImportRequestDto,
  type ObsidianImportOptionsDto,
  type ObsidianVaultFileInputDto,
} from "./import-export";

export {
  SYNC_ENTITY_TYPES,
  SYNC_OPERATIONS,
  type SyncChangeDto,
  type SyncChangesResponseDto,
  type SyncEntitiesBundleDto,
  type SyncEntityType,
  type SyncOperation,
  type SyncStateDto,
} from "./sync";

export {
  API_TOKEN_CHANNEL_HINTS,
  type ApiTokenChannelHint,
  type ApiTokenDto,
  type CreatedApiTokenDto,
  type CurrentActorProfileDto,
  type CurrentActorWorkspaceSummaryDto,
} from "./tokens";
