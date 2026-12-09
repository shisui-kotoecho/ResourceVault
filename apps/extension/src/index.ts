export {
  DEFAULT_EXTENSION_TIMEOUT_MS,
  DEFAULT_SERVER_URL,
  ExtensionApiClient,
  ExtensionApiError,
  MAX_EXTENSION_TIMEOUT_MS,
  MIN_EXTENSION_TIMEOUT_MS,
  MIN_EXTENSION_TOKEN_LENGTH,
  normalizeServerOriginPattern,
  redactExtensionSecret,
  validateExtensionConfig,
  validateExtensionServerUrl,
  type ExtensionApiClientOptions,
  type ExtensionApiErrorOptions,
  type ExtensionClientConfigInput,
  type ExtensionSyncChangesOptions,
  type ResolvedExtensionClientConfig,
} from "./lib/api-client";

export {
  createInMemoryStorageArea,
  hasBrowserExtensionRuntime,
  resolveBrowserAdapter,
  type ContextMenuClickInfo,
  type ContextMenuContextType,
  type ContextMenuCreateProperties,
  type ExtensionBrowserAdapter,
  type ExtensionEvent,
  type ExtensionMessageSender,
  type ExtensionPermissionsRequest,
  type ExtensionTab,
  type StorageAreaLike,
} from "./lib/browser-api";

export {
  EXTENSION_STORAGE_KEY,
  clearExtensionAuth,
  consumePendingDraft,
  createEmptyExtensionState,
  loadExtensionState,
  saveExtensionConfig,
  savePendingDraft,
  updateExtensionSyncCache,
  type ExtensionConfig,
  type ExtensionStorageState,
  type PendingCaptureDraft,
  type StorageTarget,
  type UpdateExtensionSyncCacheInput,
} from "./lib/storage";

export {
  EXTENSION_RESOURCE_TYPE_OPTIONS,
  buildSelectionNotePayload,
  extractActiveTabMetadata,
  findMatchingSavedResource,
  isCapturablePageUrl,
  normalizePageUrlForComparison,
  type ExtensionResourceTypeOption,
  type ExtractedTabMetadata,
  type SelectionNoteInput,
  type SelectionNotePayload,
} from "./lib/page-extract";

export {
  syncExtensionWorkspace,
  type ExtensionSyncClient,
  type SyncExtensionOptions,
  type SyncExtensionResult,
} from "./lib/sync";

export {
  BADGE_COLORS,
  CONTEXT_MENU_IDS,
  EXTENSION_COMMANDS,
  registerExtensionBackgroundHandlers,
  type ContextMenuSaveResult,
  type ExtensionRuntimeMessage,
  type ExtensionRuntimeResponse,
  type RegisterBackgroundHandlersOptions,
  type RegisteredBackgroundController,
} from "./background/index";
