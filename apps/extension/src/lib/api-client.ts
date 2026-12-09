import type {
  ApiErrorCode,
  ApiErrorEnvelope,
  ApiSuccessEnvelope,
  CollectionDto,
  CurrentActorProfileDto,
  HealthReport,
  ResourceDto,
  ResourceListQueryDto,
  ResourceSearchResultDto,
  SyncChangesResponseDto,
  SyncStateDto,
  TagDto,
  VersionConflictDetails,
  WorkspaceStatsDto,
} from "@rv/types";
import type { CreateResourceInput, CreateTagInput, UpdateResourceInput } from "@rv/validation";
import { validateCreateTagInput, validateSafeHttpUrl } from "./validation";

export const DEFAULT_SERVER_URL = "http://localhost:3000" as const;
export const DEFAULT_EXTENSION_TIMEOUT_MS = 15_000;
export const MIN_EXTENSION_TIMEOUT_MS = 1_000;
export const MAX_EXTENSION_TIMEOUT_MS = 60_000;
export const MIN_EXTENSION_TOKEN_LENGTH = 16;

const RV_TOKEN_PATTERN = /(?<![A-Za-z0-9])rv_[A-Za-z0-9._-]{4,}/g;

export interface ExtensionClientConfigInput {
  readonly serverUrl: string;
  readonly apiToken: string;
  readonly timeoutMs?: number;
}

export interface ResolvedExtensionClientConfig {
  readonly serverUrl: string;
  readonly apiToken: string;
  readonly timeoutMs: number;
}

export interface ExtensionApiErrorOptions {
  readonly statusCode: number;
  readonly code: ApiErrorCode | string;
  readonly message: string;
  readonly details?: unknown;
  readonly requestId?: string;
}

export interface ExtensionApiClientOptions extends ExtensionClientConfigInput {
  readonly fetch?: typeof globalThis.fetch;
}

export interface ExtensionSyncChangesOptions {
  readonly since?: number;
  readonly limit?: number;
  readonly includeEntities?: boolean;
}

/**
 * Redacts any exact secret match and any `rv_...` Personal Access Token
 * from error messages or structured error details.
 */
export function redactExtensionSecret(text: string, secret?: string): string {
  if (!text) {
    return text;
  }
  const withoutExact = secret ? text.split(secret).join("[REDACTED]") : text;
  return withoutExact.replace(RV_TOKEN_PATTERN, "[REDACTED]");
}

function sanitizeUnknown(value: unknown, secret?: string): unknown {
  if (typeof value === "string") {
    return redactExtensionSecret(value, secret);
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

/**
 * Validates and normalizes a ResourceVault server base URL (http:// or https://,
 * no embedded credentials, no trailing slash).
 */
export function validateExtensionServerUrl(rawServerUrl: string): string {
  const parsedSchema = validateSafeHttpUrl(rawServerUrl);
  if (!parsedSchema.ok) {
    throw new Error(
      "Invalid serverUrl: must be a valid http:// or https:// address (e.g. http://localhost:3000).",
    );
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(parsedSchema.data);
  } catch {
    throw new Error(
      "Invalid serverUrl: must be a valid http:// or https:// address (e.g. http://localhost:3000).",
    );
  }

  if (parsedUrl.username || parsedUrl.password) {
    throw new Error("Server URL must not contain embedded username or password credentials.");
  }

  if (parsedUrl.search || parsedUrl.hash) {
    throw new Error("Server URL must not contain query parameters or hash fragments.");
  }

  return parsedSchema.data.replace(/\/+$/, "");
}

/**
 * Returns the exact WebExtensions host match pattern (`${protocol}//${hostname}/*`) for a server URL.
 * Strips explicit `:port` because Chrome & Firefox MV3 host match patterns disallow ports while
 * matching all ports on that scheme + host (including `localhost`, IPv4, and bracketed IPv6 `[::1]`).
 */
export function normalizeServerOriginPattern(serverUrl: string): string {
  const normalized = validateExtensionServerUrl(serverUrl);
  const parsed = new URL(normalized);
  return `${parsed.protocol}//${parsed.hostname}/*`;
}

/**
 * Validates extension server URL and Personal Access Token (`rv_live_...` / `rv_...`).
 * Never accepts or stores user passwords.
 */
export function validateExtensionConfig(
  config: ExtensionClientConfigInput,
): ResolvedExtensionClientConfig {
  if (!config || typeof config !== "object") {
    throw new Error("Extension configuration must be an object.");
  }

  const serverUrl = validateExtensionServerUrl(config.serverUrl);

  if (typeof config.apiToken !== "string") {
    throw new Error(
      "A scoped Personal Access Token starting with 'rv_' (e.g. rv_live_...) is required.",
    );
  }

  const apiToken = config.apiToken.trim();
  if (apiToken.length === 0) {
    throw new Error(
      "A scoped Personal Access Token starting with 'rv_' (e.g. rv_live_...) is required.",
    );
  }

  if (!apiToken.startsWith("rv_")) {
    throw new Error("Personal Access Token must start with the 'rv_' prefix (e.g. rv_live_...).");
  }

  if (apiToken.length < MIN_EXTENSION_TOKEN_LENGTH) {
    throw new Error(
      `Personal Access Token must be at least ${MIN_EXTENSION_TOKEN_LENGTH} characters long.`,
    );
  }

  if (/[\r\n\s]/.test(apiToken)) {
    throw new Error("Personal Access Token must not contain whitespace or control characters.");
  }

  let timeoutMs = DEFAULT_EXTENSION_TIMEOUT_MS;
  if (config.timeoutMs !== undefined) {
    if (typeof config.timeoutMs !== "number" || !Number.isFinite(config.timeoutMs)) {
      throw new Error("Invalid timeoutMs: must be a finite number in milliseconds.");
    }
    timeoutMs = Math.min(
      MAX_EXTENSION_TIMEOUT_MS,
      Math.max(MIN_EXTENSION_TIMEOUT_MS, Math.trunc(config.timeoutMs)),
    );
  }

  return {
    serverUrl,
    apiToken,
    timeoutMs,
  };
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

function isTimeoutOrAbortError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  return error.name === "TimeoutError" || error.name === "AbortError";
}

function encodeSegment(segment: string): string {
  return encodeURIComponent(segment);
}

function buildQueryString(params: URLSearchParams): string {
  const encoded = params.toString();
  return encoded.length > 0 ? `?${encoded}` : "";
}

function createTimeoutSignal(timeoutMs: number): {
  readonly signal: AbortSignal;
  readonly cleanup: () => void;
} {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return {
      signal: AbortSignal.timeout(timeoutMs),
      cleanup: () => {
        // Native AbortSignal.timeout cleans itself up.
      },
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => {
    const err = new Error(`Request timed out after ${timeoutMs}ms.`);
    err.name = "TimeoutError";
    controller.abort(err);
  }, timeoutMs);

  return {
    signal: controller.signal,
    cleanup: () => clearTimeout(timer),
  };
}

export class ExtensionApiError extends Error {
  readonly statusCode: number;
  readonly code: ApiErrorCode | string;
  readonly details?: unknown;
  readonly requestId?: string;

  constructor(options: ExtensionApiErrorOptions) {
    super(redactExtensionSecret(options.message));
    this.name = "ExtensionApiError";
    this.statusCode = options.statusCode;
    this.code = options.code;
    this.details = options.details;
    this.requestId = options.requestId;
  }

  get isUnauthorized(): boolean {
    return this.statusCode === 401;
  }

  get isForbidden(): boolean {
    return this.statusCode === 403;
  }

  get isVersionConflict(): boolean {
    return this.statusCode === 409 && this.code === "VERSION_CONFLICT";
  }

  get isOffline(): boolean {
    return (
      this.statusCode === 0 || this.code === "NETWORK_ERROR" || this.code === "REQUEST_TIMEOUT"
    );
  }

  getVersionConflictDetails<TEntity = ResourceDto>(): VersionConflictDetails<TEntity> | null {
    if (!this.isVersionConflict || !this.details || typeof this.details !== "object") {
      return null;
    }
    const candidate = this.details as Record<string, unknown>;
    if (
      typeof candidate.expectedVersion === "number" &&
      typeof candidate.actualVersion === "number" &&
      "currentEntity" in candidate
    ) {
      return {
        expectedVersion: candidate.expectedVersion,
        actualVersion: candidate.actualVersion,
        currentEntity: candidate.currentEntity as TEntity,
      };
    }
    return null;
  }
}

/**
 * Lightweight, zero-dependency HTTP client for ResourceVault's `/api/v1/*` REST API.
 * Communicates strictly over HTTP(S) with `Authorization: Bearer <PAT>` and `X-RV-Client: extension`.
 */
export class ExtensionApiClient {
  readonly serverUrl: string;
  readonly timeoutMs: number;
  private readonly apiToken: string;
  private readonly fetchImpl: typeof globalThis.fetch;

  constructor(config: ExtensionApiClientOptions, fetchOverride?: typeof globalThis.fetch) {
    const resolved = validateExtensionConfig(config);
    this.serverUrl = resolved.serverUrl;
    this.timeoutMs = resolved.timeoutMs;
    this.apiToken = resolved.apiToken;

    const customFetch = fetchOverride ?? config.fetch ?? globalThis.fetch;
    if (typeof customFetch !== "function") {
      throw new Error("A fetch implementation is required for ExtensionApiClient.");
    }
    this.fetchImpl = customFetch;
  }

  private createHeaders(hasJsonBody: boolean, includeAuth = true): Record<string, string> {
    const headers: Record<string, string> = {
      "X-RV-Client": "extension",
      Accept: "application/json",
    };
    if (includeAuth) {
      headers.Authorization = `Bearer ${this.apiToken}`;
    }
    if (hasJsonBody) {
      headers["Content-Type"] = "application/json";
    }
    return headers;
  }

  private async parseErrorResponse(response: Response): Promise<ExtensionApiError> {
    const statusCode = response.status;
    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch {
      // Non-JSON error response; fall back to HTTP status.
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
        return new ExtensionApiError({
          statusCode,
          code: maybeEnvelope.error.code || defaultCodeForStatus(statusCode),
          message: redactExtensionSecret(rawMessage, this.apiToken),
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
        return new ExtensionApiError({
          statusCode,
          code: maybeEnvelope.code || defaultCodeForStatus(statusCode),
          message: redactExtensionSecret(maybeEnvelope.message, this.apiToken),
        });
      }
    }

    return new ExtensionApiError({
      statusCode,
      code: defaultCodeForStatus(statusCode),
      message: `ResourceVault API request failed with HTTP ${statusCode}.`,
    });
  }

  private async requestEnvelope<T>(
    path: string,
    options: {
      readonly method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
      readonly body?: unknown;
      readonly includeAuth?: boolean;
    } = {},
  ): Promise<ApiSuccessEnvelope<T>> {
    const method = options.method ?? "GET";
    const hasBody = options.body !== undefined;
    const url = `${this.serverUrl}${path}`;
    const timeout = createTimeoutSignal(this.timeoutMs);

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method,
        headers: this.createHeaders(hasBody, options.includeAuth ?? true),
        body: hasBody ? JSON.stringify(options.body) : undefined,
        credentials: "omit",
        signal: timeout.signal,
      });
    } catch (error) {
      if (isTimeoutOrAbortError(error)) {
        throw new ExtensionApiError({
          statusCode: 504,
          code: "REQUEST_TIMEOUT",
          message: `ResourceVault server request timed out after ${this.timeoutMs}ms.`,
        });
      }
      const rawMessage =
        error instanceof Error && error.message.trim().length > 0
          ? error.message
          : "Unable to reach the ResourceVault server. Check your network and server URL.";
      throw new ExtensionApiError({
        statusCode: 0,
        code: "NETWORK_ERROR",
        message: redactExtensionSecret(rawMessage, this.apiToken),
      });
    } finally {
      timeout.cleanup();
    }

    if (!response.ok) {
      throw await this.parseErrorResponse(response);
    }

    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      throw new ExtensionApiError({
        statusCode: response.status,
        code: "INVALID_RESPONSE",
        message: "ResourceVault server returned a non-JSON response.",
      });
    }

    if (!parsed || typeof parsed !== "object" || !("data" in parsed)) {
      throw new ExtensionApiError({
        statusCode: response.status,
        code: "INVALID_RESPONSE",
        message: "ResourceVault server returned an unexpected response envelope.",
      });
    }

    return parsed as ApiSuccessEnvelope<T>;
  }

  async checkHealth(): Promise<HealthReport> {
    const envelope = await this.requestEnvelope<HealthReport>("/api/health", {
      includeAuth: false,
    });
    return envelope.data;
  }

  async getMe(): Promise<CurrentActorProfileDto> {
    const envelope = await this.requestEnvelope<CurrentActorProfileDto>("/api/v1/me");
    return envelope.data;
  }

  async getWorkspaceStats(wsId: string): Promise<WorkspaceStatsDto> {
    const envelope = await this.requestEnvelope<WorkspaceStatsDto>(
      `/api/v1/workspaces/${encodeSegment(wsId)}/stats`,
    );
    return envelope.data;
  }

  async listCollections(wsId: string): Promise<CollectionDto[]> {
    const envelope = await this.requestEnvelope<CollectionDto[]>(
      `/api/v1/workspaces/${encodeSegment(wsId)}/collections`,
    );
    return envelope.data;
  }

  async listTags(wsId: string): Promise<TagDto[]> {
    const envelope = await this.requestEnvelope<TagDto[]>(
      `/api/v1/workspaces/${encodeSegment(wsId)}/tags`,
    );
    return envelope.data;
  }

  async createTag(wsId: string, input: CreateTagInput): Promise<TagDto> {
    const validated = validateCreateTagInput(input);
    if (!validated.ok) {
      throw new ExtensionApiError({
        statusCode: 400,
        code: "VALIDATION_ERROR",
        message: validated.message,
      });
    }
    const envelope = await this.requestEnvelope<TagDto>(
      `/api/v1/workspaces/${encodeSegment(wsId)}/tags`,
      {
        method: "POST",
        body: validated.data,
      },
    );
    return envelope.data;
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
      `/api/v1/workspaces/${encodeSegment(wsId)}/resources${buildQueryString(params)}`,
    );

    return {
      items: envelope.data,
      nextCursor: envelope.meta?.nextCursor ?? null,
      totalCount: envelope.meta?.totalCount ?? envelope.data.length,
    };
  }

  async getResource(wsId: string, id: string): Promise<ResourceDto> {
    const envelope = await this.requestEnvelope<ResourceDto>(
      `/api/v1/workspaces/${encodeSegment(wsId)}/resources/${encodeSegment(id)}`,
    );
    return envelope.data;
  }

  async createResource(wsId: string, input: CreateResourceInput): Promise<ResourceDto> {
    const envelope = await this.requestEnvelope<ResourceDto>(
      `/api/v1/workspaces/${encodeSegment(wsId)}/resources`,
      {
        method: "POST",
        body: input,
      },
    );
    return envelope.data;
  }

  async updateResource(wsId: string, id: string, input: UpdateResourceInput): Promise<ResourceDto> {
    const envelope = await this.requestEnvelope<ResourceDto>(
      `/api/v1/workspaces/${encodeSegment(wsId)}/resources/${encodeSegment(id)}`,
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
      `/api/v1/workspaces/${encodeSegment(wsId)}/resources/${encodeSegment(id)}/favorite`,
      {
        method: "POST",
        body,
      },
    );
    return envelope.data;
  }

  async getSyncState(wsId: string): Promise<SyncStateDto> {
    const envelope = await this.requestEnvelope<SyncStateDto>(
      `/api/v1/workspaces/${encodeSegment(wsId)}/sync/state`,
    );
    return envelope.data;
  }

  async getSyncChanges(
    wsId: string,
    options: ExtensionSyncChangesOptions = {},
  ): Promise<SyncChangesResponseDto> {
    const params = new URLSearchParams();
    if (options.since !== undefined) {
      params.set("since", String(Math.max(0, Math.trunc(options.since))));
    }
    if (options.limit !== undefined) {
      params.set("limit", String(Math.max(1, Math.min(200, Math.trunc(options.limit)))));
    }
    if (options.includeEntities !== undefined) {
      params.set("includeEntities", options.includeEntities ? "true" : "false");
    }

    const envelope = await this.requestEnvelope<SyncChangesResponseDto>(
      `/api/v1/workspaces/${encodeSegment(wsId)}/sync/changes${buildQueryString(params)}`,
    );
    return envelope.data;
  }
}
