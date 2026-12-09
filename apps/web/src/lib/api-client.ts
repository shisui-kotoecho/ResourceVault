import type {
  ActorChannel,
  ApiErrorCode,
  ApiErrorEnvelope,
  ApiPaginationMeta,
  ApiSuccessEnvelope,
  AttachmentDto,
  AttachmentKind,
  AuditLogEntryDto,
  AvatarType,
  BuiltInAvatarId,
  BulkDeleteMode,
  BulkDeleteResourcesResultDto,
  CollectionDto,
  DuplicatePolicy,
  EmailChangeRequestResultDto,
  EmptyTrashResultDto,
  ExportWorkspaceOptionsDto,
  FetchedUrlMetadataDto,
  ImportExecuteResultDto,
  ImportPayloadDto,
  ImportPreviewResultDto,
  ObsidianImportOptionsDto,
  ResourceDto,
  ResourceListQueryDto,
  ResourceSearchResultDto,
  ResourceTypeDto,
  SyncChangesResponseDto,
  SyncStateDto,
  TagDto,
  TagTone,
  UserProfileDto,
  UserSettingsDto,
  VersionConflictDetails,
  WorkspaceDto,
  WorkspaceMemberDto,
  WorkspaceRole,
  WorkspaceStatsDto,
} from "@rv/types";

export interface CurrentActorWorkspaceSummaryDto {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly type: "personal" | "team";
  readonly role: WorkspaceRole;
}

export interface CurrentActorProfileDto {
  readonly userId: string;
  readonly name?: string;
  readonly email: string;
  readonly emailVerified?: boolean;
  readonly avatarType?: AvatarType;
  readonly avatarPresetId?: BuiltInAvatarId | null;
  readonly avatarUrl?: string | null;
  readonly authMethod: "session" | "api_token";
  readonly channel: ActorChannel;
  readonly workspaces: readonly CurrentActorWorkspaceSummaryDto[];
}

export interface CreateWorkspacePayload {
  readonly name: string;
  readonly slug?: string;
}

export interface CreateResourcePayload {
  readonly title: string;
  readonly url?: string | null;
  readonly description?: string | null;
  readonly content?: string | null;
  readonly notes?: string | null;
  readonly faviconUrl?: string | null;
  readonly resourceTypeId?: string;
  readonly resourceTypeSlug?: string;
  readonly collectionIds?: readonly string[];
  readonly tagIds?: readonly string[];
  readonly isFavorite?: boolean;
  readonly isArchived?: boolean;
  readonly metadata?: Record<string, unknown>;
}

export interface UpdateResourcePayload {
  readonly expectedVersion: number;
  readonly title?: string;
  readonly url?: string | null;
  readonly description?: string | null;
  readonly content?: string | null;
  readonly notes?: string | null;
  readonly faviconUrl?: string | null;
  readonly resourceTypeId?: string;
  readonly resourceTypeSlug?: string;
  readonly collectionIds?: readonly string[];
  readonly tagIds?: readonly string[];
  readonly isFavorite?: boolean;
  readonly metadata?: Record<string, unknown>;
}

export interface ToggleFavoritePayload {
  readonly isFavorite?: boolean;
  readonly expectedVersion?: number;
}

export interface ToggleArchivePayload {
  readonly isArchived?: boolean;
  readonly expectedVersion?: number;
}

export type BulkDeleteResourcesPayload =
  | {
      readonly mode: BulkDeleteMode;
      readonly selectAllMatching?: false;
      readonly ids: readonly string[];
    }
  | {
      readonly mode: BulkDeleteMode;
      readonly selectAllMatching: true;
      readonly filter: {
        readonly q?: string;
        readonly view?: ResourceListQueryDto["view"];
        readonly collectionId?: string;
        readonly tagIds?: readonly string[];
        readonly resourceTypes?: readonly string[];
        readonly domain?: string;
      };
      readonly excludedIds?: readonly string[];
    };

export interface CreateCollectionPayload {
  readonly name: string;
  readonly slug?: string;
  readonly description?: string | null;
  readonly parentId?: string | null;
  readonly icon?: string;
  readonly color?: string;
  readonly sortOrder?: number;
}

export interface UpdateCollectionPayload {
  readonly name?: string;
  readonly slug?: string;
  readonly description?: string | null;
  readonly parentId?: string | null;
  readonly icon?: string;
  readonly color?: string;
  readonly sortOrder?: number;
  readonly expectedVersion?: number;
}

export interface CreateTagPayload {
  readonly name: string;
  readonly color?: TagTone;
}

export interface UpdateTagPayload {
  readonly name?: string;
  readonly color?: TagTone;
}

export interface ExportDownloadResult {
  readonly blob: Blob;
  readonly filename: string;
  readonly contentType: string;
}

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode | string;
  readonly requestId?: string;
  readonly details?: unknown;

  constructor(options: {
    readonly message: string;
    readonly status: number;
    readonly code: ApiErrorCode | string;
    readonly requestId?: string;
    readonly details?: unknown;
  }) {
    super(options.message);
    this.name = "ApiClientError";
    this.status = options.status;
    this.code = options.code;
    this.requestId = options.requestId;
    this.details = options.details;
  }
}

export function isVersionConflictError(
  error: unknown,
): error is ApiClientError & { readonly details?: VersionConflictDetails<ResourceDto> } {
  return error instanceof ApiClientError && error.code === "VERSION_CONFLICT";
}

export function isUnauthorizedError(error: unknown): error is ApiClientError {
  return error instanceof ApiClientError && (error.status === 401 || error.code === "UNAUTHORIZED");
}

export function isNetworkError(error: unknown): boolean {
  if (error instanceof ApiClientError) {
    return error.status === 0 || error.status >= 502;
  }
  return error instanceof TypeError;
}

export function getFieldErrors(error: unknown): Record<string, string[]> | null {
  if (!(error instanceof ApiClientError) || !error.details || typeof error.details !== "object") {
    return null;
  }
  const candidate = (error.details as { readonly fieldErrors?: unknown }).fieldErrors;
  if (!candidate || typeof candidate !== "object") {
    return null;
  }
  return candidate as Record<string, string[]>;
}

export function getErrorMessage(
  error: unknown,
  fallback = "Something went wrong. Please try again.",
): string {
  if (error instanceof ApiClientError) {
    const fieldErrors = getFieldErrors(error);
    if (fieldErrors) {
      const firstIssue = Object.values(fieldErrors).flat().find(Boolean);
      if (firstIssue) {
        return firstIssue;
      }
    }
    return error.message || fallback;
  }
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return fallback;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

async function parseErrorResponse(response: Response): Promise<ApiClientError> {
  const status = response.status;
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    // Ignore non-JSON error responses and fall back to status code.
  }

  if (payload && typeof payload === "object") {
    const maybeEnvelope = payload as Partial<ApiErrorEnvelope> & {
      readonly message?: string;
      readonly code?: string;
    };
    if (maybeEnvelope.error && typeof maybeEnvelope.error === "object") {
      return new ApiClientError({
        status,
        code: maybeEnvelope.error.code || "INTERNAL_ERROR",
        message: maybeEnvelope.error.message || `Request failed with status ${status}.`,
        requestId: maybeEnvelope.error.requestId,
        details: maybeEnvelope.error.details,
      });
    }
    if (typeof maybeEnvelope.message === "string" && maybeEnvelope.message.trim().length > 0) {
      return new ApiClientError({
        status,
        code: maybeEnvelope.code || "BAD_REQUEST",
        message: maybeEnvelope.message,
      });
    }
  }

  return new ApiClientError({
    status,
    code: status === 401 ? "UNAUTHORIZED" : status === 403 ? "FORBIDDEN" : "INTERNAL_ERROR",
    message: `Request failed with status ${status}.`,
  });
}

async function requestEnvelope<T>(
  url: string,
  options: {
    readonly method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
    readonly body?: unknown;
    readonly signal?: AbortSignal;
  } = {},
): Promise<ApiSuccessEnvelope<T>> {
  const { method = "GET", body, signal } = options;
  const headers: Record<string, string> = {
    Accept: "application/json",
  };

  let encodedBody: string | undefined;
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    encodedBody = JSON.stringify(body);
  }

  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers,
      body: encodedBody,
      credentials: "same-origin",
      cache: "no-store",
      signal,
    });
  } catch (error) {
    if (isAbortError(error)) {
      throw error;
    }
    throw new ApiClientError({
      status: 0,
      code: "INTERNAL_ERROR",
      message: "Unable to reach the ResourceVault server. Check your connection and retry.",
    });
  }

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  const parsed = (await response.json()) as ApiSuccessEnvelope<T>;
  return parsed;
}

function encodeId(id: string): string {
  return encodeURIComponent(id);
}

function buildQueryString(params: URLSearchParams): string {
  const qs = params.toString();
  return qs.length > 0 ? `?${qs}` : "";
}

function extractFilenameFromDisposition(
  header: string | null,
  fallbackFormat: ExportWorkspaceOptionsDto["format"],
): string {
  if (header) {
    const utf8Match = /filename\*=UTF-8''([^;]+)/i.exec(header);
    if (utf8Match?.[1]) {
      try {
        return decodeURIComponent(utf8Match[1].trim());
      } catch {
        // Fall through to plain filename match.
      }
    }
    const plainMatch = /filename="?([^";]+)"?/i.exec(header);
    if (plainMatch?.[1]) {
      return plainMatch[1].trim();
    }
  }
  const ext = fallbackFormat === "html" ? "html" : fallbackFormat === "csv" ? "csv" : "json";
  return `resourcevault-export.${ext}`;
}

export const apiClient = {
  // ── Auth ────────────────────────────────────────────────────────────────
  async signOut(): Promise<void> {
    const response = await fetch("/api/auth/sign-out", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      credentials: "same-origin",
      cache: "no-store",
      body: JSON.stringify({}),
    });

    if (!response.ok && response.status !== 401) {
      throw await parseErrorResponse(response);
    }
  },

  async getMe(signal?: AbortSignal): Promise<CurrentActorProfileDto> {
    const res = await requestEnvelope<CurrentActorProfileDto>("/api/v1/me", { signal });
    return res.data;
  },

  // ── Workspaces ──────────────────────────────────────────────────────────
  async listWorkspaces(signal?: AbortSignal): Promise<WorkspaceDto[]> {
    const res = await requestEnvelope<WorkspaceDto[]>("/api/v1/workspaces", { signal });
    return res.data;
  },

  async createWorkspace(input: CreateWorkspacePayload): Promise<WorkspaceDto> {
    const res = await requestEnvelope<WorkspaceDto>("/api/v1/workspaces", {
      method: "POST",
      body: input,
    });
    return res.data;
  },

  async getWorkspaceStats(wsId: string, signal?: AbortSignal): Promise<WorkspaceStatsDto> {
    const res = await requestEnvelope<WorkspaceStatsDto>(
      `/api/v1/workspaces/${encodeId(wsId)}/stats`,
      { signal },
    );
    return res.data;
  },

  async listResourceTypes(wsId: string, signal?: AbortSignal): Promise<ResourceTypeDto[]> {
    const res = await requestEnvelope<ResourceTypeDto[]>(
      `/api/v1/workspaces/${encodeId(wsId)}/resource-types`,
      { signal },
    );
    return res.data;
  },

  // ── Resources ───────────────────────────────────────────────────────────
  async listResources(
    wsId: string,
    query: ResourceListQueryDto = {},
    signal?: AbortSignal,
  ): Promise<ResourceSearchResultDto & { readonly meta?: ApiPaginationMeta }> {
    const params = new URLSearchParams();
    if (query.q && query.q.trim().length > 0) {
      params.set("q", query.q.trim());
    }
    if (query.view) {
      params.set("view", query.view);
    }
    if (query.collectionId) {
      params.set("collectionId", query.collectionId);
    }
    if (query.tagIds && query.tagIds.length > 0) {
      for (const tagId of query.tagIds) {
        params.append("tagIds", tagId);
      }
    }
    if (query.resourceTypes && query.resourceTypes.length > 0) {
      for (const typeSlug of query.resourceTypes) {
        params.append("resourceTypes", typeSlug);
      }
    }
    if (query.domain && query.domain.trim().length > 0) {
      params.set("domain", query.domain.trim());
    }
    if (query.sort) {
      params.set("sort", query.sort);
    }
    if (query.cursor) {
      params.set("cursor", query.cursor);
    }
    if (query.limit !== undefined) {
      params.set("limit", String(query.limit));
    }

    const res = await requestEnvelope<ResourceDto[]>(
      `/api/v1/workspaces/${encodeId(wsId)}/resources${buildQueryString(params)}`,
      { signal },
    );

    return {
      items: res.data,
      nextCursor: res.meta?.nextCursor ?? null,
      totalCount: res.meta?.totalCount ?? res.data.length,
      meta: res.meta,
    };
  },

  async getResource(wsId: string, resourceId: string, signal?: AbortSignal): Promise<ResourceDto> {
    const res = await requestEnvelope<ResourceDto>(
      `/api/v1/workspaces/${encodeId(wsId)}/resources/${encodeId(resourceId)}`,
      { signal },
    );
    return res.data;
  },

  async createResource(wsId: string, input: CreateResourcePayload): Promise<ResourceDto> {
    const res = await requestEnvelope<ResourceDto>(
      `/api/v1/workspaces/${encodeId(wsId)}/resources`,
      {
        method: "POST",
        body: input,
      },
    );
    return res.data;
  },

  async updateResource(
    wsId: string,
    resourceId: string,
    input: UpdateResourcePayload,
  ): Promise<ResourceDto> {
    const res = await requestEnvelope<ResourceDto>(
      `/api/v1/workspaces/${encodeId(wsId)}/resources/${encodeId(resourceId)}`,
      {
        method: "PATCH",
        body: input,
      },
    );
    return res.data;
  },

  async toggleFavoriteResource(
    wsId: string,
    resourceId: string,
    input: ToggleFavoritePayload = {},
  ): Promise<ResourceDto> {
    const res = await requestEnvelope<ResourceDto>(
      `/api/v1/workspaces/${encodeId(wsId)}/resources/${encodeId(resourceId)}/favorite`,
      {
        method: "POST",
        body: input,
      },
    );
    return res.data;
  },

  async toggleArchiveResource(
    wsId: string,
    resourceId: string,
    input: ToggleArchivePayload = {},
  ): Promise<ResourceDto> {
    const res = await requestEnvelope<ResourceDto>(
      `/api/v1/workspaces/${encodeId(wsId)}/resources/${encodeId(resourceId)}/archive`,
      {
        method: "POST",
        body: input,
      },
    );
    return res.data;
  },

  async moveResourceToTrash(wsId: string, resourceId: string): Promise<ResourceDto> {
    const res = await requestEnvelope<ResourceDto>(
      `/api/v1/workspaces/${encodeId(wsId)}/resources/${encodeId(resourceId)}/trash`,
      {
        method: "POST",
      },
    );
    return res.data;
  },

  async restoreResourceFromTrash(wsId: string, resourceId: string): Promise<ResourceDto> {
    const res = await requestEnvelope<ResourceDto>(
      `/api/v1/workspaces/${encodeId(wsId)}/resources/${encodeId(resourceId)}/restore`,
      {
        method: "POST",
      },
    );
    return res.data;
  },

  async deleteResourcePermanently(
    wsId: string,
    resourceId: string,
  ): Promise<{ readonly deletedId: string }> {
    const res = await requestEnvelope<{ readonly deletedId: string }>(
      `/api/v1/workspaces/${encodeId(wsId)}/resources/${encodeId(resourceId)}`,
      {
        method: "DELETE",
      },
    );
    return res.data;
  },

  async emptyTrash(wsId: string): Promise<EmptyTrashResultDto> {
    const res = await requestEnvelope<EmptyTrashResultDto>(
      `/api/v1/workspaces/${encodeId(wsId)}/trash/empty`,
      {
        method: "POST",
      },
    );
    return res.data;
  },

  async bulkDeleteResources(
    wsId: string,
    payload: BulkDeleteResourcesPayload,
  ): Promise<BulkDeleteResourcesResultDto> {
    const res = await requestEnvelope<BulkDeleteResourcesResultDto>(
      `/api/v1/workspaces/${encodeId(wsId)}/resources/bulk-delete`,
      {
        method: "POST",
        body: payload,
      },
    );
    return res.data;
  },

  // ── Collections ─────────────────────────────────────────────────────────
  async listCollections(wsId: string, signal?: AbortSignal): Promise<CollectionDto[]> {
    const res = await requestEnvelope<CollectionDto[]>(
      `/api/v1/workspaces/${encodeId(wsId)}/collections`,
      { signal },
    );
    return res.data;
  },

  async createCollection(wsId: string, input: CreateCollectionPayload): Promise<CollectionDto> {
    const res = await requestEnvelope<CollectionDto>(
      `/api/v1/workspaces/${encodeId(wsId)}/collections`,
      {
        method: "POST",
        body: input,
      },
    );
    return res.data;
  },

  async updateCollection(
    wsId: string,
    collectionId: string,
    input: UpdateCollectionPayload,
  ): Promise<CollectionDto> {
    const res = await requestEnvelope<CollectionDto>(
      `/api/v1/workspaces/${encodeId(wsId)}/collections/${encodeId(collectionId)}`,
      {
        method: "PATCH",
        body: input,
      },
    );
    return res.data;
  },

  async deleteCollection(
    wsId: string,
    collectionId: string,
  ): Promise<{ readonly deletedId: string }> {
    const res = await requestEnvelope<{ readonly deletedId: string }>(
      `/api/v1/workspaces/${encodeId(wsId)}/collections/${encodeId(collectionId)}`,
      {
        method: "DELETE",
      },
    );
    return res.data;
  },

  // ── Tags ────────────────────────────────────────────────────────────────
  async listTags(wsId: string, signal?: AbortSignal): Promise<TagDto[]> {
    const res = await requestEnvelope<TagDto[]>(`/api/v1/workspaces/${encodeId(wsId)}/tags`, {
      signal,
    });
    return res.data;
  },

  async createTag(wsId: string, input: CreateTagPayload): Promise<TagDto> {
    const res = await requestEnvelope<TagDto>(`/api/v1/workspaces/${encodeId(wsId)}/tags`, {
      method: "POST",
      body: input,
    });
    return res.data;
  },

  async updateTag(wsId: string, tagId: string, input: UpdateTagPayload): Promise<TagDto> {
    const res = await requestEnvelope<TagDto>(
      `/api/v1/workspaces/${encodeId(wsId)}/tags/${encodeId(tagId)}`,
      {
        method: "PATCH",
        body: input,
      },
    );
    return res.data;
  },

  async deleteTag(wsId: string, tagId: string): Promise<{ readonly deletedId: string }> {
    const res = await requestEnvelope<{ readonly deletedId: string }>(
      `/api/v1/workspaces/${encodeId(wsId)}/tags/${encodeId(tagId)}`,
      {
        method: "DELETE",
      },
    );
    return res.data;
  },

  // ── Import & Export ─────────────────────────────────────────────────────
  async previewImport(wsId: string, input: ImportPayloadDto): Promise<ImportPreviewResultDto> {
    const res = await requestEnvelope<ImportPreviewResultDto>(
      `/api/v1/workspaces/${encodeId(wsId)}/import`,
      {
        method: "POST",
        body: {
          ...input,
          mode: "preview",
        },
      },
    );
    return res.data;
  },

  async executeImport(wsId: string, input: ImportPayloadDto): Promise<ImportExecuteResultDto> {
    const res = await requestEnvelope<ImportExecuteResultDto>(
      `/api/v1/workspaces/${encodeId(wsId)}/import`,
      {
        method: "POST",
        body: {
          ...input,
          mode: "execute",
        },
      },
    );
    return res.data;
  },

  buildExportUrl(wsId: string, options: ExportWorkspaceOptionsDto): string {
    const params = new URLSearchParams();
    params.set("format", options.format);
    if (options.view) {
      params.set("view", options.view);
    }
    if (options.collectionId) {
      params.set("collectionId", options.collectionId);
    }
    if (options.tagIds && options.tagIds.length > 0) {
      for (const tagId of options.tagIds) {
        params.append("tagIds", tagId);
      }
    }
    if (options.q && options.q.trim().length > 0) {
      params.set("q", options.q.trim());
    }
    return `/api/v1/workspaces/${encodeId(wsId)}/export${buildQueryString(params)}`;
  },

  async exportWorkspace(
    wsId: string,
    options: ExportWorkspaceOptionsDto,
  ): Promise<ExportDownloadResult> {
    const url = this.buildExportUrl(wsId, options);
    let response: Response;
    try {
      response = await fetch(url, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      });
    } catch {
      throw new ApiClientError({
        status: 0,
        code: "INTERNAL_ERROR",
        message: "Unable to download export from the server. Please retry.",
      });
    }

    if (!response.ok) {
      throw await parseErrorResponse(response);
    }

    const contentType = response.headers.get("content-type") ?? "application/octet-stream";
    const filename = extractFilenameFromDisposition(
      response.headers.get("content-disposition"),
      options.format,
    );
    const blob = await response.blob();

    return { blob, filename, contentType };
  },

  async getSyncState(wsId: string, signal?: AbortSignal): Promise<SyncStateDto> {
    const res = await requestEnvelope<SyncStateDto>(
      `/api/v1/workspaces/${encodeId(wsId)}/sync/state`,
      { signal },
    );
    return res.data;
  },

  async getSyncChanges(
    wsId: string,
    options: {
      readonly since?: number;
      readonly limit?: number;
      readonly includeEntities?: boolean;
    } = {},
    signal?: AbortSignal,
  ): Promise<SyncChangesResponseDto> {
    const params = new URLSearchParams();
    if (options.since !== undefined) {
      params.set("since", String(options.since));
    }
    if (options.limit !== undefined) {
      params.set("limit", String(options.limit));
    }
    if (options.includeEntities !== undefined) {
      params.set("includeEntities", options.includeEntities ? "true" : "false");
    }
    const res = await requestEnvelope<SyncChangesResponseDto>(
      `/api/v1/workspaces/${encodeId(wsId)}/sync/changes${buildQueryString(params)}`,
      { signal },
    );
    return res.data;
  },

  async fetchUrlMetadata(wsId: string, url: string): Promise<FetchedUrlMetadataDto> {
    const res = await requestEnvelope<FetchedUrlMetadataDto>(
      `/api/v1/workspaces/${encodeId(wsId)}/metadata/fetch`,
      {
        method: "POST",
        body: { url },
      },
    );
    return res.data;
  },

  async listAttachments(
    wsId: string,
    resourceId: string,
    signal?: AbortSignal,
  ): Promise<AttachmentDto[]> {
    const res = await requestEnvelope<AttachmentDto[]>(
      `/api/v1/workspaces/${encodeId(wsId)}/resources/${encodeId(resourceId)}/attachments`,
      { signal },
    );
    return res.data;
  },

  async uploadAttachment(
    wsId: string,
    resourceId: string,
    file: File,
    kind: AttachmentKind = "file",
  ): Promise<AttachmentDto> {
    const formData = new FormData();
    formData.append("file", file);
    formData.append("kind", kind);

    let response: Response;
    try {
      response = await fetch(
        `/api/v1/workspaces/${encodeId(wsId)}/resources/${encodeId(resourceId)}/attachments`,
        {
          method: "POST",
          credentials: "same-origin",
          body: formData,
        },
      );
    } catch {
      throw new ApiClientError({
        status: 0,
        code: "INTERNAL_ERROR",
        message: "Unable to upload attachment to the server.",
      });
    }

    if (!response.ok) {
      throw await parseErrorResponse(response);
    }

    const parsed = (await response.json()) as ApiSuccessEnvelope<AttachmentDto>;
    return parsed.data;
  },

  async deleteAttachment(wsId: string, attachmentId: string): Promise<{ deletedId: string }> {
    const res = await requestEnvelope<{ deletedId: string }>(
      `/api/v1/workspaces/${encodeId(wsId)}/attachments/${encodeId(attachmentId)}`,
      { method: "DELETE" },
    );
    return res.data;
  },

  async listAuditLogs(
    wsId: string,
    options: { readonly limit?: number; readonly action?: string } = {},
    signal?: AbortSignal,
  ): Promise<AuditLogEntryDto[]> {
    const params = new URLSearchParams();
    if (options.limit !== undefined) params.set("limit", String(options.limit));
    if (options.action) params.set("action", options.action);
    const res = await requestEnvelope<AuditLogEntryDto[]>(
      `/api/v1/workspaces/${encodeId(wsId)}/audit-logs${buildQueryString(params)}`,
      { signal },
    );
    return res.data;
  },

  async listWorkspaceMembers(wsId: string, signal?: AbortSignal): Promise<WorkspaceMemberDto[]> {
    const res = await requestEnvelope<WorkspaceMemberDto[]>(
      `/api/v1/workspaces/${encodeId(wsId)}/members`,
      { signal },
    );
    return res.data;
  },

  async getUserSettings(signal?: AbortSignal): Promise<UserSettingsDto> {
    const res = await requestEnvelope<UserSettingsDto>("/api/v1/settings", { signal });
    return res.data;
  },

  async updateUserSettings(
    payload: Partial<
      Pick<UserSettingsDto, "locale" | "defaultView" | "defaultSort" | "metadataFetchOptIn">
    >,
  ): Promise<UserSettingsDto> {
    const res = await requestEnvelope<UserSettingsDto>("/api/v1/settings", {
      method: "PATCH",
      body: payload,
    });
    return res.data;
  },

  async getProfile(signal?: AbortSignal): Promise<UserProfileDto> {
    const res = await requestEnvelope<UserProfileDto>("/api/v1/profile", { signal });
    return res.data;
  },

  async updateProfile(payload: {
    readonly name?: string;
    readonly username?: string | null;
    readonly avatarPresetId?: BuiltInAvatarId | null;
  }): Promise<UserProfileDto> {
    const res = await requestEnvelope<UserProfileDto>("/api/v1/profile", {
      method: "PATCH",
      body: payload,
    });
    return res.data;
  },

  async uploadAvatar(file: File, onProgress?: (percent: number) => void): Promise<UserProfileDto> {
    const formData = new FormData();
    formData.append("file", file);

    if (typeof XMLHttpRequest !== "undefined") {
      return new Promise<UserProfileDto>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", "/api/v1/profile/avatar", true);
        xhr.withCredentials = true;

        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable && event.total > 0) {
            onProgress?.(Math.min(100, Math.round((event.loaded / event.total) * 100)));
          }
        };

        xhr.onload = () => {
          let parsed: ApiSuccessEnvelope<UserProfileDto> | ApiErrorEnvelope | null;
          try {
            parsed = JSON.parse(xhr.responseText) as
              ApiSuccessEnvelope<UserProfileDto> | ApiErrorEnvelope;
          } catch {
            parsed = null;
          }

          if (xhr.status >= 200 && xhr.status < 300 && parsed && "data" in parsed) {
            onProgress?.(100);
            resolve(parsed.data);
            return;
          }

          const errObj = parsed && "error" in parsed ? parsed.error : undefined;
          reject(
            new ApiClientError({
              status: xhr.status,
              code: errObj?.code ?? "INTERNAL_ERROR",
              message: errObj?.message ?? `Avatar upload failed (${xhr.status}).`,
              requestId: errObj?.requestId,
              details: errObj?.details,
            }),
          );
        };

        xhr.onerror = () => {
          reject(
            new ApiClientError({
              status: 0,
              code: "INTERNAL_ERROR",
              message: "Network error while uploading avatar.",
            }),
          );
        };

        xhr.send(formData);
      });
    }

    const response = await fetch("/api/v1/profile/avatar", {
      method: "POST",
      credentials: "same-origin",
      body: formData,
    });
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    const parsed = (await response.json()) as ApiSuccessEnvelope<UserProfileDto>;
    return parsed.data;
  },

  async removeAvatar(): Promise<UserProfileDto> {
    const res = await requestEnvelope<UserProfileDto>("/api/v1/profile/avatar", {
      method: "DELETE",
    });
    return res.data;
  },

  async requestEmailChange(newEmail: string): Promise<EmailChangeRequestResultDto> {
    const res = await requestEnvelope<EmailChangeRequestResultDto>("/api/v1/profile/email", {
      method: "POST",
      body: { newEmail },
    });
    return res.data;
  },

  async importObsidianZip(
    wsId: string,
    file: File,
    params: {
      readonly mode: "preview" | "execute";
      readonly duplicatePolicy: DuplicatePolicy;
      readonly options?: ObsidianImportOptionsDto;
      readonly onProgress?: (percent: number) => void;
    },
  ): Promise<ImportPreviewResultDto | ImportExecuteResultDto> {
    const formData = new FormData();
    formData.append("file", file);
    formData.append("mode", params.mode);
    formData.append("duplicatePolicy", params.duplicatePolicy);
    if (params.options) {
      formData.append("options", JSON.stringify(params.options));
    }

    return sendMultipartImport(wsId, formData, params.onProgress);
  },

  async importObsidianVaultFiles(
    wsId: string,
    files: readonly { readonly file: File; readonly relativePath: string }[],
    params: {
      readonly mode: "preview" | "execute";
      readonly duplicatePolicy: DuplicatePolicy;
      readonly options?: ObsidianImportOptionsDto;
      readonly selectedFilesCount?: number;
      readonly warnings?: readonly string[];
      readonly onProgress?: (percent: number) => void;
    },
  ): Promise<ImportPreviewResultDto | ImportExecuteResultDto> {
    const formData = new FormData();
    const relPaths: string[] = [];
    for (const entry of files) {
      formData.append("files", entry.file, entry.file.name);
      relPaths.push(entry.relativePath);
    }
    formData.append("relativePaths", JSON.stringify(relPaths));
    formData.append("mode", params.mode);
    formData.append("duplicatePolicy", params.duplicatePolicy);
    if (params.selectedFilesCount !== undefined) {
      formData.append("selectedFilesCount", String(params.selectedFilesCount));
    }
    if (params.warnings && params.warnings.length > 0) {
      formData.append("warnings", JSON.stringify(params.warnings));
    }
    if (params.options) {
      formData.append("options", JSON.stringify(params.options));
    }

    return sendMultipartImport(wsId, formData, params.onProgress);
  },
};

async function sendMultipartImport(
  wsId: string,
  formData: FormData,
  onProgress?: (percent: number) => void,
): Promise<ImportPreviewResultDto | ImportExecuteResultDto> {
  const url = `/api/v1/workspaces/${encodeId(wsId)}/import`;

  if (typeof XMLHttpRequest !== "undefined" && onProgress) {
    return new Promise<ImportPreviewResultDto | ImportExecuteResultDto>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", url, true);
      xhr.withCredentials = true;

      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) {
          onProgress(Math.min(95, Math.round((event.loaded / event.total) * 95)));
        }
      };

      xhr.onload = () => {
        let parsed:
          | ApiSuccessEnvelope<ImportPreviewResultDto | ImportExecuteResultDto>
          | ApiErrorEnvelope
          | null;
        try {
          parsed = JSON.parse(xhr.responseText) as
            ApiSuccessEnvelope<ImportPreviewResultDto | ImportExecuteResultDto> | ApiErrorEnvelope;
        } catch {
          parsed = null;
        }

        if (xhr.status >= 200 && xhr.status < 300 && parsed && "data" in parsed) {
          onProgress(100);
          resolve(parsed.data);
          return;
        }

        const errObj = parsed && "error" in parsed ? parsed.error : undefined;
        reject(
          new ApiClientError({
            status: xhr.status,
            code: errObj?.code ?? "INTERNAL_ERROR",
            message: errObj?.message ?? `Import request failed (${xhr.status}).`,
            requestId: errObj?.requestId,
            details: errObj?.details,
          }),
        );
      };

      xhr.onerror = () => {
        reject(
          new ApiClientError({
            status: 0,
            code: "INTERNAL_ERROR",
            message: "Unable to upload vault files to the server.",
          }),
        );
      };

      xhr.send(formData);
    });
  }

  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      credentials: "same-origin",
      body: formData,
    });
  } catch {
    throw new ApiClientError({
      status: 0,
      code: "INTERNAL_ERROR",
      message: "Unable to upload vault files to the server.",
    });
  }

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  const parsed = (await response.json()) as ApiSuccessEnvelope<
    ImportPreviewResultDto | ImportExecuteResultDto
  >;
  return parsed.data;
}
