import type { BuiltInResourceTypeSlug, CollectionDto, PermissionScope, TagDto } from "@rv/types";
import {
  DEFAULT_SERVER_URL,
  validateExtensionConfig,
  validateExtensionServerUrl,
} from "./api-client";
import type { ExtensionBrowserAdapter, StorageAreaLike } from "./browser-api";

export const EXTENSION_STORAGE_KEY = "rv_extension_state_v1" as const;

const FORBIDDEN_SECRET_KEYS = new Set([
  "password",
  "passwd",
  "pwd",
  "userpassword",
  "user_password",
  "accountpassword",
]);

export type StorageTarget = StorageAreaLike | Pick<ExtensionBrowserAdapter, "storageLocal">;

export interface PendingCaptureDraft {
  readonly mode: "page" | "selection";
  readonly title: string;
  readonly url: string | null;
  readonly description: string | null;
  readonly notes: string | null;
  readonly selectedText: string | null;
  readonly resourceTypeSlug: BuiltInResourceTypeSlug;
  readonly capturedAt: string;
}

export interface ExtensionConfig {
  readonly serverUrl: string;
  readonly apiToken: string;
  readonly workspaceId?: string | null;
  readonly workspaceName?: string | null;
  readonly userEmail?: string | null;
  readonly tokenScopes?: readonly PermissionScope[] | null;
}

export interface ExtensionStorageState {
  readonly serverUrl: string;
  readonly apiToken: string | null;
  readonly workspaceId: string | null;
  readonly workspaceName: string | null;
  readonly userEmail: string | null;
  readonly tokenScopes: readonly PermissionScope[] | null;
  readonly lastSyncSeq: number | null;
  readonly lastSyncedAt: string | null;
  readonly cachedCollections: readonly CollectionDto[];
  readonly cachedTags: readonly TagDto[];
  readonly pendingDraft: PendingCaptureDraft | null;
}

export interface UpdateExtensionSyncCacheInput {
  readonly workspaceId?: string | null;
  readonly lastSyncSeq: number | null;
  readonly lastSyncedAt: string | null;
  readonly cachedCollections?: readonly CollectionDto[];
  readonly cachedTags?: readonly TagDto[];
}

function unwrapStorageArea(target: StorageTarget): StorageAreaLike {
  if ("storageLocal" in target && target.storageLocal) {
    return target.storageLocal;
  }
  return target as StorageAreaLike;
}

function assertNoForbiddenPasswordKeys(input: unknown): void {
  if (!input || typeof input !== "object") {
    return;
  }
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (FORBIDDEN_SECRET_KEYS.has(key.toLowerCase()) && value !== undefined) {
      throw new Error(
        "ResourceVault extension never accepts or stores user passwords. Authenticate with a scoped Personal Access Token (rv_...).",
      );
    }
  }
}

function sanitizeNullableString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function sanitizeTokenScopes(value: unknown): readonly PermissionScope[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const scopes = value.filter((entry): entry is PermissionScope => typeof entry === "string");
  return scopes;
}

function sanitizePendingDraft(value: unknown): PendingCaptureDraft | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const raw = value as Record<string, unknown>;
  const mode = raw.mode === "selection" ? "selection" : "page";
  const title = typeof raw.title === "string" ? raw.title : "";
  const url = sanitizeNullableString(raw.url);
  const description = typeof raw.description === "string" ? raw.description : null;
  const notes = typeof raw.notes === "string" ? raw.notes : null;
  const selectedText = typeof raw.selectedText === "string" ? raw.selectedText : null;
  const resourceTypeSlug = (
    typeof raw.resourceTypeSlug === "string" && raw.resourceTypeSlug.trim().length > 0
      ? raw.resourceTypeSlug.trim()
      : mode === "selection"
        ? "note"
        : "bookmark"
  ) as BuiltInResourceTypeSlug;
  const capturedAt =
    typeof raw.capturedAt === "string" && raw.capturedAt.length > 0
      ? raw.capturedAt
      : new Date().toISOString();

  return {
    mode,
    title,
    url,
    description,
    notes,
    selectedText,
    resourceTypeSlug,
    capturedAt,
  };
}

export function createEmptyExtensionState(
  serverUrl: string = DEFAULT_SERVER_URL,
): ExtensionStorageState {
  let normalizedServerUrl: string;
  try {
    normalizedServerUrl = validateExtensionServerUrl(serverUrl);
  } catch {
    normalizedServerUrl = DEFAULT_SERVER_URL;
  }

  return {
    serverUrl: normalizedServerUrl,
    apiToken: null,
    workspaceId: null,
    workspaceName: null,
    userEmail: null,
    tokenScopes: null,
    lastSyncSeq: null,
    lastSyncedAt: null,
    cachedCollections: [],
    cachedTags: [],
    pendingDraft: null,
  };
}

function sanitizeLoadedState(raw: unknown): ExtensionStorageState {
  if (!raw || typeof raw !== "object") {
    return createEmptyExtensionState();
  }

  const record = raw as Record<string, unknown>;
  let serverUrl: string = DEFAULT_SERVER_URL;
  if (typeof record.serverUrl === "string") {
    try {
      serverUrl = validateExtensionServerUrl(record.serverUrl);
    } catch {
      serverUrl = DEFAULT_SERVER_URL;
    }
  }

  const apiToken = sanitizeNullableString(record.apiToken);
  const workspaceId = sanitizeNullableString(record.workspaceId);
  const workspaceName = sanitizeNullableString(record.workspaceName);
  const userEmail = sanitizeNullableString(record.userEmail);
  const tokenScopes = sanitizeTokenScopes(record.tokenScopes);
  const lastSyncSeq =
    typeof record.lastSyncSeq === "number" &&
    Number.isFinite(record.lastSyncSeq) &&
    record.lastSyncSeq >= 0
      ? Math.trunc(record.lastSyncSeq)
      : null;
  const lastSyncedAt = sanitizeNullableString(record.lastSyncedAt);
  const cachedCollections = Array.isArray(record.cachedCollections)
    ? (record.cachedCollections as CollectionDto[])
    : [];
  const cachedTags = Array.isArray(record.cachedTags) ? (record.cachedTags as TagDto[]) : [];
  const pendingDraft = sanitizePendingDraft(record.pendingDraft);

  // Allowlist-only serialization guarantees no extraneous or password keys ever survive.
  return {
    serverUrl,
    apiToken,
    workspaceId,
    workspaceName,
    userEmail,
    tokenScopes,
    lastSyncSeq,
    lastSyncedAt,
    cachedCollections,
    cachedTags,
    pendingDraft,
  };
}

async function persistExtensionState(
  storage: StorageTarget,
  state: ExtensionStorageState,
): Promise<ExtensionStorageState> {
  const clean = sanitizeLoadedState(state);
  const area = unwrapStorageArea(storage);
  await area.set({ [EXTENSION_STORAGE_KEY]: clean });
  return clean;
}

/**
 * Loads the device-local extension state from `storage.local`.
 */
export async function loadExtensionState(storage: StorageTarget): Promise<ExtensionStorageState> {
  const area = unwrapStorageArea(storage);
  const rawMap = await area.get(EXTENSION_STORAGE_KEY);
  return sanitizeLoadedState(rawMap[EXTENSION_STORAGE_KEY]);
}

/**
 * Validates and persists server URL, scoped PAT (`rv_...`), and workspace identity
 * strictly to device-local `storage.local`. Rejects any `password` key.
 */
export async function saveExtensionConfig(
  storage: StorageTarget,
  config: ExtensionConfig,
): Promise<ExtensionStorageState> {
  assertNoForbiddenPasswordKeys(config);
  const validated = validateExtensionConfig({
    serverUrl: config.serverUrl,
    apiToken: config.apiToken,
  });

  const existing = await loadExtensionState(storage);
  const nextWorkspaceId =
    config.workspaceId !== undefined
      ? sanitizeNullableString(config.workspaceId)
      : existing.workspaceId;
  const targetChanged =
    existing.serverUrl !== validated.serverUrl || existing.workspaceId !== nextWorkspaceId;

  const nextState: ExtensionStorageState = {
    serverUrl: validated.serverUrl,
    apiToken: validated.apiToken,
    workspaceId: nextWorkspaceId,
    workspaceName:
      config.workspaceName !== undefined
        ? sanitizeNullableString(config.workspaceName)
        : targetChanged
          ? null
          : existing.workspaceName,
    userEmail:
      config.userEmail !== undefined
        ? sanitizeNullableString(config.userEmail)
        : targetChanged
          ? null
          : existing.userEmail,
    tokenScopes:
      config.tokenScopes !== undefined
        ? sanitizeTokenScopes(config.tokenScopes)
        : targetChanged
          ? null
          : existing.tokenScopes,
    lastSyncSeq: targetChanged ? null : existing.lastSyncSeq,
    lastSyncedAt: targetChanged ? null : existing.lastSyncedAt,
    cachedCollections: targetChanged ? [] : existing.cachedCollections,
    cachedTags: targetChanged ? [] : existing.cachedTags,
    pendingDraft: existing.pendingDraft,
  };

  return persistExtensionState(storage, nextState);
}

/**
 * Wipes stored Personal Access Token, identity, sync cursor, cached metadata, and pending drafts.
 * Optionally preserves `serverUrl` (default: true) for fast reconnect.
 */
export async function clearExtensionAuth(
  storage: StorageTarget,
  options: { readonly keepServerUrl?: boolean } = {},
): Promise<ExtensionStorageState> {
  const keepServerUrl = options.keepServerUrl ?? true;
  const existing = await loadExtensionState(storage);
  const cleared = createEmptyExtensionState(
    keepServerUrl ? existing.serverUrl : DEFAULT_SERVER_URL,
  );
  return persistExtensionState(storage, cleared);
}

/**
 * Persists updated sync cursor and cached collections/tags into `storage.local`.
 */
export async function updateExtensionSyncCache(
  storage: StorageTarget,
  update: UpdateExtensionSyncCacheInput,
): Promise<ExtensionStorageState> {
  assertNoForbiddenPasswordKeys(update);
  const existing = await loadExtensionState(storage);

  const nextState: ExtensionStorageState = {
    ...existing,
    workspaceId: update.workspaceId !== undefined ? update.workspaceId : existing.workspaceId,
    lastSyncSeq: update.lastSyncSeq,
    lastSyncedAt: update.lastSyncedAt,
    cachedCollections:
      update.cachedCollections !== undefined
        ? [...update.cachedCollections]
        : existing.cachedCollections,
    cachedTags: update.cachedTags !== undefined ? [...update.cachedTags] : existing.cachedTags,
  };

  return persistExtensionState(storage, nextState);
}

/**
 * Stores a pending capture draft (for example from a keyboard shortcut or context menu)
 * in `storage.local` so the popup can prefill it on open.
 */
export async function savePendingDraft(
  storage: StorageTarget,
  draft: PendingCaptureDraft,
): Promise<ExtensionStorageState> {
  assertNoForbiddenPasswordKeys(draft);
  const existing = await loadExtensionState(storage);
  const nextState: ExtensionStorageState = {
    ...existing,
    pendingDraft: sanitizePendingDraft(draft),
  };
  return persistExtensionState(storage, nextState);
}

/**
 * Atomically reads and clears any pending capture draft stored in `storage.local`.
 */
export async function consumePendingDraft(
  storage: StorageTarget,
): Promise<PendingCaptureDraft | null> {
  const existing = await loadExtensionState(storage);
  if (!existing.pendingDraft) {
    return null;
  }

  const draft = existing.pendingDraft;
  await persistExtensionState(storage, {
    ...existing,
    pendingDraft: null,
  });
  return draft;
}
