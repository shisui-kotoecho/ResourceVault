import type {
  ActorChannel,
  ApiErrorCode,
  ApiErrorEnvelope,
  ApiSuccessEnvelope,
  CollectionDto,
  ExportWorkspaceOptionsDto,
  ImportExportFormat,
  PermissionScope,
  ResourceDto,
  ResourceListQueryDto,
  ResourceSearchResultDto,
  TagDto,
  TagTone,
  WorkspaceRole,
} from "@rv/types";
import { uuidSchema } from "@rv/validation";
import {
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  redactSecret,
  validateMcpClientConfig,
  type McpClientConfig,
  type ResolvedMcpClientConfig,
} from "./config";

export interface McpActorWorkspaceSummaryDto {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly type: "personal" | "team";
  readonly role: WorkspaceRole;
}

export interface McpActorProfileDto {
  readonly userId: string;
  readonly email: string;
  readonly authMethod: "session" | "api_token";
  readonly channel: ActorChannel;
  readonly apiTokenId?: string | null;
  readonly tokenWorkspaceId?: string | null;
  readonly tokenScopes?: readonly PermissionScope[] | null;
  readonly workspaces: readonly McpActorWorkspaceSummaryDto[];
}

export interface CreateResourceApiInput {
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

export interface UpdateResourceApiInput {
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

export interface CreateCollectionApiInput {
  readonly name: string;
  readonly slug?: string;
  readonly description?: string | null;
  readonly parentId?: string | null;
  readonly icon?: string;
  readonly color?: string;
  readonly sortOrder?: number;
}

export interface UpdateCollectionApiInput {
  readonly name?: string;
  readonly slug?: string;
  readonly description?: string | null;
  readonly parentId?: string | null;
  readonly icon?: string;
  readonly color?: string;
  readonly sortOrder?: number;
  readonly expectedVersion?: number;
}

export interface CreateTagApiInput {
  readonly name: string;
  readonly color?: TagTone;
}

export interface ExportResourcesResult {
  readonly format: ImportExportFormat;
  readonly filename: string;
  readonly contentType: string;
  readonly resourceCount: number | null;
  readonly content: string;
}

export interface ResourceVaultApiErrorOptions {
  readonly statusCode: number;
  readonly code: ApiErrorCode | string;
  readonly message: string;
  readonly details?: unknown;
  readonly requestId?: string;
}

export class ResourceVaultApiError extends Error {
  readonly statusCode: number;
  readonly code: ApiErrorCode | string;
  readonly details?: unknown;
  readonly requestId?: string;

  constructor(options: ResourceVaultApiErrorOptions) {
    super(options.message);
    this.name = "ResourceVaultApiError";
    this.statusCode = options.statusCode;
    this.code = options.code;
    this.details = options.details;
    this.requestId = options.requestId;
  }
}

export interface ResourceVaultHttpClientOptions extends McpClientConfig {
  readonly fetch?: typeof globalThis.fetch;
}

type FetchOverride = typeof globalThis.fetch | { readonly fetch?: typeof globalThis.fetch };

const USER_AGENT = `${MCP_SERVER_NAME}/${MCP_SERVER_VERSION}`;

function encodeId(id: string): string {
  return encodeURIComponent(id);
}

function buildQueryString(params: URLSearchParams): string {
  const encoded = params.toString();
  return encoded.length > 0 ? `?${encoded}` : "";
}

function defaultCodeForStatus(statusCode: number): ApiErrorCode {
  switch (statusCode) {
    case 400:
      return "BAD_REQUEST";
    case 401:
      return "UNAUTHORIZED";
    case 403:
      return "FORBIDDEN";
    case 404:
      return "NOT_FOUND";
    case 409:
      return "CONFLICT";
    case 422:
      return "UNPROCESSABLE_ENTITY";
    case 429:
      return "RATE_LIMITED";
    default:
      return "INTERNAL_ERROR";
  }
}

function sanitizeUnknown(value: unknown, secret: string): unknown {
  if (typeof value === "string") {
    return redactSecret(value, secret);
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeUnknown(item, secret));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      out[key] = sanitizeUnknown(entry, secret);
    }
    return out;
  }
  return value;
}

function extractFilenameFromDisposition(
  header: string | null,
  fallbackFormat: ImportExportFormat,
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
  return `resourcevault-export.${fallbackFormat}`;
}

function isTimeoutOrAbortError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  return error.name === "TimeoutError" || error.name === "AbortError";
}

/**
 * Typed HTTP client for ResourceVault's /api/v1/* REST API.
 * Enforces Bearer PAT authentication, X-RV-Client: mcp header, and strict request timeouts.
 */
export class ResourceVaultHttpClient {
  readonly apiBaseUrl: string;
  readonly timeoutMs: number;
  readonly defaultWorkspaceId?: string;
  private readonly apiToken: string;
  private readonly fetchImpl: typeof globalThis.fetch;
  private cachedWorkspaceId: string | undefined;
  private pendingWorkspaceResolution: Promise<string> | undefined;

  constructor(config: ResourceVaultHttpClientOptions, fetchOverride?: FetchOverride) {
    const resolved: ResolvedMcpClientConfig = validateMcpClientConfig(config);
    this.apiBaseUrl = resolved.apiBaseUrl;
    this.timeoutMs = resolved.timeoutMs;
    this.defaultWorkspaceId = resolved.workspaceId;
    this.apiToken = resolved.apiToken;

    const customFetch =
      typeof fetchOverride === "function"
        ? fetchOverride
        : (fetchOverride?.fetch ?? config.fetch ?? globalThis.fetch);

    if (typeof customFetch !== "function") {
      throw new Error("A fetch implementation is required for ResourceVaultHttpClient.");
    }
    this.fetchImpl = customFetch;
    this.cachedWorkspaceId = resolved.workspaceId;
  }

  private createHeaders(hasJsonBody: boolean): Record<string, string> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiToken}`,
      "X-RV-Client": "mcp",
      Accept: "application/json",
      "User-Agent": USER_AGENT,
    };
    if (hasJsonBody) {
      headers["Content-Type"] = "application/json";
    }
    return headers;
  }

  private async parseErrorResponse(response: Response): Promise<ResourceVaultApiError> {
    const statusCode = response.status;
    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch {
      // Non-JSON error body; fall back to HTTP status text.
    }

    if (payload && typeof payload === "object") {
      const maybeEnvelope = payload as Partial<ApiErrorEnvelope> & {
        readonly message?: string;
        readonly code?: string;
      };
      if (maybeEnvelope.error && typeof maybeEnvelope.error === "object") {
        const rawMessage =
          typeof maybeEnvelope.error.message === "string" &&
          maybeEnvelope.error.message.trim().length > 0
            ? maybeEnvelope.error.message
            : `ResourceVault API request failed with HTTP ${statusCode}.`;
        return new ResourceVaultApiError({
          statusCode,
          code: maybeEnvelope.error.code || defaultCodeForStatus(statusCode),
          message: redactSecret(rawMessage, this.apiToken),
          details:
            maybeEnvelope.error.details !== undefined
              ? sanitizeUnknown(maybeEnvelope.error.details, this.apiToken)
              : undefined,
          requestId:
            typeof maybeEnvelope.error.requestId === "string"
              ? maybeEnvelope.error.requestId
              : undefined,
        });
      }
      if (typeof maybeEnvelope.message === "string" && maybeEnvelope.message.trim().length > 0) {
        return new ResourceVaultApiError({
          statusCode,
          code: maybeEnvelope.code || defaultCodeForStatus(statusCode),
          message: redactSecret(maybeEnvelope.message, this.apiToken),
        });
      }
    }

    return new ResourceVaultApiError({
      statusCode,
      code: defaultCodeForStatus(statusCode),
      message: `ResourceVault API request failed with HTTP ${statusCode}.`,
    });
  }

  private async executeFetch(
    path: string,
    options: {
      readonly method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
      readonly body?: unknown;
    } = {},
  ): Promise<Response> {
    const method = options.method ?? "GET";
    const hasBody = options.body !== undefined;
    const url = `${this.apiBaseUrl}${path}`;

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method,
        headers: this.createHeaders(hasBody),
        body: hasBody ? JSON.stringify(options.body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      if (isTimeoutOrAbortError(error)) {
        throw new ResourceVaultApiError({
          statusCode: 504,
          code: "REQUEST_TIMEOUT",
          message: `ResourceVault API request timed out after ${this.timeoutMs}ms.`,
        });
      }
      const rawMessage =
        error instanceof Error && error.message.trim().length > 0
          ? error.message
          : "Unable to reach the ResourceVault API server.";
      throw new ResourceVaultApiError({
        statusCode: 0,
        code: "NETWORK_ERROR",
        message: redactSecret(rawMessage, this.apiToken),
      });
    }

    if (!response.ok) {
      throw await this.parseErrorResponse(response);
    }

    return response;
  }

  private async requestEnvelope<T>(
    path: string,
    options: {
      readonly method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
      readonly body?: unknown;
    } = {},
  ): Promise<ApiSuccessEnvelope<T>> {
    const response = await this.executeFetch(path, options);
    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      throw new ResourceVaultApiError({
        statusCode: response.status,
        code: "INVALID_RESPONSE",
        message: "ResourceVault API returned a non-JSON response.",
      });
    }

    if (!parsed || typeof parsed !== "object" || !("data" in parsed)) {
      throw new ResourceVaultApiError({
        statusCode: response.status,
        code: "INVALID_RESPONSE",
        message: "ResourceVault API returned an unexpected response envelope.",
      });
    }

    return parsed as ApiSuccessEnvelope<T>;
  }

  async getMe(): Promise<McpActorProfileDto> {
    const envelope = await this.requestEnvelope<McpActorProfileDto>("/api/v1/me");
    if (this.cachedWorkspaceId === undefined) {
      const resolved = envelope.data.tokenWorkspaceId ?? envelope.data.workspaces[0]?.id;
      if (resolved) {
        this.cachedWorkspaceId = resolved;
      }
    }
    return envelope.data;
  }

  async resolveWorkspaceId(overrideWorkspaceId?: string): Promise<string> {
    if (overrideWorkspaceId !== undefined) {
      const parsed = uuidSchema.safeParse(overrideWorkspaceId.trim());
      if (!parsed.success) {
        throw new ResourceVaultApiError({
          statusCode: 400,
          code: "VALIDATION_ERROR",
          message: "workspaceId must be a valid UUID.",
        });
      }
      return parsed.data;
    }

    if (this.cachedWorkspaceId) {
      return this.cachedWorkspaceId;
    }

    if (!this.pendingWorkspaceResolution) {
      this.pendingWorkspaceResolution = this.getMe()
        .then((profile) => {
          const resolved = profile.tokenWorkspaceId ?? profile.workspaces[0]?.id;
          if (!resolved) {
            throw new ResourceVaultApiError({
              statusCode: 400,
              code: "WORKSPACE_NOT_FOUND",
              message:
                "No accessible workspace was found for this API token. Set RV_WORKSPACE_ID or verify token membership.",
            });
          }
          this.cachedWorkspaceId = resolved;
          return resolved;
        })
        .finally(() => {
          this.pendingWorkspaceResolution = undefined;
        });
    }

    return this.pendingWorkspaceResolution;
  }

  async searchResources(
    wsId: string,
    query: ResourceListQueryDto = {},
  ): Promise<ResourceSearchResultDto> {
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
      for (const slug of query.resourceTypes) {
        params.append("resourceTypes", slug);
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

    const envelope = await this.requestEnvelope<ResourceDto[]>(
      `/api/v1/workspaces/${encodeId(wsId)}/resources${buildQueryString(params)}`,
    );

    return {
      items: envelope.data,
      nextCursor: envelope.meta?.nextCursor ?? null,
      totalCount: envelope.meta?.totalCount ?? envelope.data.length,
    };
  }

  async getResource(wsId: string, id: string): Promise<ResourceDto> {
    const envelope = await this.requestEnvelope<ResourceDto>(
      `/api/v1/workspaces/${encodeId(wsId)}/resources/${encodeId(id)}`,
    );
    return envelope.data;
  }

  async createResource(wsId: string, input: CreateResourceApiInput): Promise<ResourceDto> {
    const envelope = await this.requestEnvelope<ResourceDto>(
      `/api/v1/workspaces/${encodeId(wsId)}/resources`,
      {
        method: "POST",
        body: input,
      },
    );
    return envelope.data;
  }

  async updateResource(
    wsId: string,
    id: string,
    input: UpdateResourceApiInput,
  ): Promise<ResourceDto> {
    const envelope = await this.requestEnvelope<ResourceDto>(
      `/api/v1/workspaces/${encodeId(wsId)}/resources/${encodeId(id)}`,
      {
        method: "PATCH",
        body: input,
      },
    );
    return envelope.data;
  }

  async toggleFavorite(wsId: string, id: string, isFavorite?: boolean): Promise<ResourceDto> {
    const body = isFavorite !== undefined ? { isFavorite } : {};
    const envelope = await this.requestEnvelope<ResourceDto>(
      `/api/v1/workspaces/${encodeId(wsId)}/resources/${encodeId(id)}/favorite`,
      {
        method: "POST",
        body,
      },
    );
    return envelope.data;
  }

  async toggleArchive(wsId: string, id: string, isArchived?: boolean): Promise<ResourceDto> {
    const body = isArchived !== undefined ? { isArchived } : {};
    const envelope = await this.requestEnvelope<ResourceDto>(
      `/api/v1/workspaces/${encodeId(wsId)}/resources/${encodeId(id)}/archive`,
      {
        method: "POST",
        body,
      },
    );
    return envelope.data;
  }

  async moveToTrash(wsId: string, id: string): Promise<ResourceDto> {
    const envelope = await this.requestEnvelope<ResourceDto>(
      `/api/v1/workspaces/${encodeId(wsId)}/resources/${encodeId(id)}/trash`,
      {
        method: "POST",
      },
    );
    return envelope.data;
  }

  async restoreResource(wsId: string, id: string): Promise<ResourceDto> {
    const envelope = await this.requestEnvelope<ResourceDto>(
      `/api/v1/workspaces/${encodeId(wsId)}/resources/${encodeId(id)}/restore`,
      {
        method: "POST",
      },
    );
    return envelope.data;
  }

  async deleteResourcePermanently(
    wsId: string,
    id: string,
  ): Promise<{ readonly deletedId: string }> {
    const envelope = await this.requestEnvelope<{ readonly deletedId: string }>(
      `/api/v1/workspaces/${encodeId(wsId)}/resources/${encodeId(id)}`,
      {
        method: "DELETE",
      },
    );
    return envelope.data;
  }

  async listCollections(wsId: string): Promise<CollectionDto[]> {
    const envelope = await this.requestEnvelope<CollectionDto[]>(
      `/api/v1/workspaces/${encodeId(wsId)}/collections`,
    );
    return envelope.data;
  }

  async createCollection(wsId: string, input: CreateCollectionApiInput): Promise<CollectionDto> {
    const envelope = await this.requestEnvelope<CollectionDto>(
      `/api/v1/workspaces/${encodeId(wsId)}/collections`,
      {
        method: "POST",
        body: input,
      },
    );
    return envelope.data;
  }

  async updateCollection(
    wsId: string,
    id: string,
    input: UpdateCollectionApiInput,
  ): Promise<CollectionDto> {
    const envelope = await this.requestEnvelope<CollectionDto>(
      `/api/v1/workspaces/${encodeId(wsId)}/collections/${encodeId(id)}`,
      {
        method: "PATCH",
        body: input,
      },
    );
    return envelope.data;
  }

  async deleteCollection(wsId: string, id: string): Promise<{ readonly deletedId: string }> {
    const envelope = await this.requestEnvelope<{ readonly deletedId: string }>(
      `/api/v1/workspaces/${encodeId(wsId)}/collections/${encodeId(id)}`,
      {
        method: "DELETE",
      },
    );
    return envelope.data;
  }

  async listTags(wsId: string): Promise<TagDto[]> {
    const envelope = await this.requestEnvelope<TagDto[]>(
      `/api/v1/workspaces/${encodeId(wsId)}/tags`,
    );
    return envelope.data;
  }

  async createTag(wsId: string, input: CreateTagApiInput): Promise<TagDto> {
    const envelope = await this.requestEnvelope<TagDto>(
      `/api/v1/workspaces/${encodeId(wsId)}/tags`,
      {
        method: "POST",
        body: input,
      },
    );
    return envelope.data;
  }

  async exportResources(
    wsId: string,
    query: ExportWorkspaceOptionsDto,
  ): Promise<ExportResourcesResult> {
    const params = new URLSearchParams();
    params.set("format", query.format);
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
    if (query.q && query.q.trim().length > 0) {
      params.set("q", query.q.trim());
    }

    const response = await this.executeFetch(
      `/api/v1/workspaces/${encodeId(wsId)}/export${buildQueryString(params)}`,
      { method: "GET" },
    );

    const content = await response.text();
    const contentType = response.headers.get("content-type") ?? "text/plain; charset=utf-8";
    const filename = extractFilenameFromDisposition(
      response.headers.get("content-disposition"),
      query.format,
    );
    const rawCount = response.headers.get("x-resource-count");
    const parsedCount = rawCount !== null ? Number.parseInt(rawCount, 10) : Number.NaN;
    const resourceCount = Number.isFinite(parsedCount) && parsedCount >= 0 ? parsedCount : null;

    return {
      format: query.format,
      filename,
      contentType,
      resourceCount,
      content,
    };
  }
}
