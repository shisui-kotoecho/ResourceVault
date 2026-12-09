export const TAG_TONES = ["neutral", "blue", "purple", "cyan", "emerald", "amber", "rose"] as const;
export type TagTone = (typeof TAG_TONES)[number];

export const RESOURCE_VIEWS = ["all", "favorites", "archive", "trash"] as const;
export type ResourceView = (typeof RESOURCE_VIEWS)[number];

export const RESOURCE_SORT_OPTIONS = [
  "date_desc",
  "date_asc",
  "title_asc",
  "favorites_first",
  "type_asc",
  "relevance",
] as const;
export type ResourceSortOption = (typeof RESOURCE_SORT_OPTIONS)[number];

export const WORKSPACE_TYPES = ["personal", "team"] as const;
export type WorkspaceType = (typeof WORKSPACE_TYPES)[number];

export interface WorkspaceDto {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly type: WorkspaceType;
  readonly role: "owner" | "admin" | "editor" | "viewer";
  readonly ownerId: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ResourceTypeDto {
  readonly id: string;
  readonly workspaceId: string | null;
  readonly slug: string;
  readonly label: string;
  readonly icon: string;
  readonly color: string;
  readonly isSystem: boolean;
  readonly schemaHint: Record<string, unknown>;
}

export interface CollectionSummaryDto {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly icon: string;
  readonly color: string;
}

export interface CollectionDto extends CollectionSummaryDto {
  readonly workspaceId: string;
  readonly parentId: string | null;
  readonly description: string | null;
  readonly sortOrder: number;
  readonly resourceCount: number;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface TagSummaryDto {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly color: string;
}

export interface TagDto extends TagSummaryDto {
  readonly workspaceId: string;
  readonly resourceCount: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ResourceDto {
  readonly id: string;
  readonly workspaceId: string;
  readonly ownerId: string;
  readonly updatedById: string;
  readonly resourceTypeId: string;
  readonly resourceType: ResourceTypeDto;
  readonly title: string;
  readonly url: string | null;
  readonly normalizedUrl: string | null;
  readonly domain: string | null;
  readonly description: string | null;
  readonly content: string | null;
  readonly faviconUrl: string | null;
  readonly thumbnailAttachmentId: string | null;
  readonly isFavorite: boolean;
  readonly isArchived: boolean;
  readonly archivedAt: string | null;
  readonly isTrashed: boolean;
  readonly trashedAt: string | null;
  readonly version: number;
  readonly metadata: Record<string, unknown>;
  readonly collections: readonly CollectionSummaryDto[];
  readonly tags: readonly TagSummaryDto[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface WorkspaceStatsDto {
  readonly totalResources: number;
  readonly favoritesCount: number;
  readonly collectionsCount: number;
  readonly tagsUsedCount: number;
  readonly archivedCount: number;
  readonly trashedCount: number;
}

export interface ResourceListQueryDto {
  readonly q?: string;
  readonly view?: ResourceView;
  readonly collectionId?: string;
  readonly tagIds?: readonly string[];
  readonly resourceTypes?: readonly string[];
  readonly domain?: string;
  readonly sort?: ResourceSortOption;
  readonly cursor?: string;
  readonly limit?: number;
}

export interface ResourceSearchResultDto {
  readonly items: readonly ResourceDto[];
  readonly nextCursor: string | null;
  readonly totalCount: number;
}

export interface EmptyTrashResultDto {
  readonly deletedCount: number;
  readonly deletedIds: readonly string[];
}

export type AttachmentKind = "file" | "thumbnail" | "favicon" | "preview";

export interface AttachmentDto {
  readonly id: string;
  readonly workspaceId: string;
  readonly resourceId: string;
  readonly uploadedById: string;
  readonly originalFilename: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly kind: AttachmentKind;
  readonly downloadUrl: string;
  readonly createdAt: string;
}

export interface FetchedUrlMetadataDto {
  readonly url: string;
  readonly finalUrl: string;
  readonly title: string | null;
  readonly description: string | null;
  readonly faviconUrl: string | null;
  readonly siteName: string | null;
}

export interface AuditLogEntryDto {
  readonly id: string;
  readonly workspaceId: string | null;
  readonly actorUserId: string | null;
  readonly actorEmail: string | null;
  readonly actorType: "web" | "api" | "mcp" | "extension" | "system";
  readonly apiTokenId: string | null;
  readonly action: string;
  readonly entityType: string;
  readonly entityId: string | null;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: string;
}

export interface WorkspaceMemberDto {
  readonly id: string;
  readonly workspaceId: string;
  readonly userId: string;
  readonly name: string;
  readonly email: string;
  readonly role: "owner" | "admin" | "editor" | "viewer";
  readonly createdAt: string;
}

export interface UserSettingsDto {
  readonly locale: string;
  readonly defaultView: "grid" | "list";
  readonly defaultSort: ResourceSortOption;
  readonly metadataFetchOptIn: boolean;
  readonly updatedAt: string;
}

export const BUILT_IN_AVATAR_IDS = [
  "indigo-orb",
  "violet-prism",
  "cyan-wave",
  "emerald-grid",
  "amber-horizon",
  "rose-pulse",
  "slate-monolith",
  "cobalt-rings",
  "teal-compass",
  "crimson-spark",
  "obsidian-hex",
  "aurora-crest",
] as const;

export type BuiltInAvatarId = (typeof BUILT_IN_AVATAR_IDS)[number];

export type AvatarType = "none" | "preset" | "upload";

export interface BuiltInAvatarPreset {
  readonly id: BuiltInAvatarId;
  readonly label: string;
  readonly from: string;
  readonly to: string;
  readonly accent: string;
}

export const BUILT_IN_AVATAR_PRESETS: readonly BuiltInAvatarPreset[] = [
  { id: "indigo-orb", label: "Indigo Orb", from: "#4F46E5", to: "#9333EA", accent: "#E0E7FF" },
  { id: "violet-prism", label: "Violet Prism", from: "#7C3AED", to: "#C026D3", accent: "#F3E8FF" },
  { id: "cyan-wave", label: "Cyan Wave", from: "#0284C7", to: "#06B6D4", accent: "#CFFAFE" },
  { id: "emerald-grid", label: "Emerald Grid", from: "#059669", to: "#10B981", accent: "#D1FAE5" },
  {
    id: "amber-horizon",
    label: "Amber Horizon",
    from: "#D97706",
    to: "#F59E0B",
    accent: "#FEF3C7",
  },
  { id: "rose-pulse", label: "Rose Pulse", from: "#E11D48", to: "#F43F5E", accent: "#FFE4E6" },
  {
    id: "slate-monolith",
    label: "Slate Monolith",
    from: "#334155",
    to: "#64748B",
    accent: "#E2E8F0",
  },
  { id: "cobalt-rings", label: "Cobalt Rings", from: "#1D4ED8", to: "#3B82F6", accent: "#DBEAFE" },
  { id: "teal-compass", label: "Teal Compass", from: "#0F766E", to: "#14B8A6", accent: "#CCFBF1" },
  {
    id: "crimson-spark",
    label: "Crimson Spark",
    from: "#9F1239",
    to: "#FB7185",
    accent: "#FFE4E6",
  },
  { id: "obsidian-hex", label: "Obsidian Hex", from: "#1E1B4B", to: "#4338CA", accent: "#C7D2FE" },
  { id: "aurora-crest", label: "Aurora Crest", from: "#0EA5E9", to: "#8B5CF6", accent: "#EDE9FE" },
] as const;

export interface UserProfileDto {
  readonly id: string;
  readonly name: string;
  readonly username: string | null;
  readonly email: string;
  readonly emailVerified: boolean;
  readonly avatarType: AvatarType;
  readonly avatarPresetId: BuiltInAvatarId | null;
  readonly avatarUrl: string | null;
  readonly maxAvatarBytes: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface EmailChangeRequestResultDto {
  readonly requestedEmail: string;
  readonly verificationSent: boolean;
  readonly message: string;
}

export type BulkDeleteMode = "trash" | "permanent";

export type BulkDeleteFailureReason = "NOT_FOUND" | "FORBIDDEN";

export interface BulkDeleteFailureItemDto {
  readonly id: string;
  readonly code: BulkDeleteFailureReason;
  readonly message: string;
}

export interface BulkDeleteResourcesResultDto {
  readonly mode: BulkDeleteMode;
  readonly requestedCount: number;
  readonly deletedCount: number;
  readonly deletedIds: readonly string[];
  readonly failed: readonly BulkDeleteFailureItemDto[];
  readonly truncated?: boolean;
}
