import type { ResourceDto } from "@rv/types";
import { ExtensionApiClient, ExtensionApiError, redactExtensionSecret } from "../lib/api-client";
import {
  hasBrowserExtensionRuntime,
  resolveBrowserAdapter,
  type ContextMenuClickInfo,
  type ExtensionBrowserAdapter,
  type ExtensionTab,
} from "../lib/browser-api";
import {
  buildSelectionNotePayload,
  extractActiveTabMetadata,
  isCapturablePageUrl,
} from "../lib/page-extract";
import { loadExtensionState, savePendingDraft, type PendingCaptureDraft } from "../lib/storage";
import { syncExtensionWorkspace, type SyncExtensionResult } from "../lib/sync";

export const CONTEXT_MENU_IDS = {
  SAVE_PAGE: "rv-save-page",
  SAVE_SELECTION: "rv-save-selection",
  SAVE_LINK: "rv-save-link",
} as const;

export const EXTENSION_COMMANDS = {
  SAVE_SELECTION: "save-selection",
} as const;

export const BADGE_COLORS = {
  SUCCESS: "#10B981",
  INFO: "#3B82F6",
  ERROR: "#F42C37",
} as const;

export type ExtensionRuntimeMessage =
  | {
      readonly type: "SAVE_CURRENT_SELECTION_DRAFT";
      readonly draft?: PendingCaptureDraft;
    }
  | {
      readonly type: "SYNC_NOW";
      readonly forceFull?: boolean;
    };

export type ExtensionRuntimeResponse =
  | {
      readonly ok: true;
      readonly draft?: PendingCaptureDraft;
      readonly result?: SyncExtensionResult;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

export interface ContextMenuSaveResult {
  readonly ok: boolean;
  readonly resource?: ResourceDto;
  readonly reason?:
    "unauthenticated" | "invalid_url" | "empty_selection" | "api_error" | "unknown_menu";
  readonly error?: string;
}

export interface RegisterBackgroundHandlersOptions {
  readonly fetch?: typeof globalThis.fetch;
  readonly createClient?: (config: {
    readonly serverUrl: string;
    readonly apiToken: string;
  }) => ExtensionApiClient;
  readonly badgeResetMs?: number;
}

export interface RegisteredBackgroundController {
  setupContextMenus(): Promise<void>;
  handleContextMenuClick(
    info: ContextMenuClickInfo,
    tab?: ExtensionTab,
  ): Promise<ContextMenuSaveResult>;
  handleRuntimeMessage(message: unknown): Promise<ExtensionRuntimeResponse>;
  handleCommand(command: string, tab?: ExtensionTab): Promise<PendingCaptureDraft | null>;
}

function clampTitle(raw: string, fallback: string): string {
  const cleaned = raw.trim();
  const base = cleaned.length > 0 ? cleaned : fallback;
  return base.length <= 300 ? base : `${base.slice(0, 299).trimEnd()}…`;
}

function hostnameFallback(url: string): string {
  try {
    return new URL(url).hostname || "Saved Link";
  } catch {
    return "Saved Link";
  }
}

async function flashBadge(
  adapter: ExtensionBrowserAdapter,
  options: {
    readonly text: string;
    readonly color: string;
    readonly tabId?: number;
    readonly resetMs: number;
  },
): Promise<void> {
  const badgeTarget = options.tabId !== undefined ? { tabId: options.tabId } : {};
  try {
    await adapter.action.setBadgeBackgroundColor({ color: options.color, ...badgeTarget });
    await adapter.action.setBadgeText({ text: options.text, ...badgeTarget });
  } catch {
    // Ignore badge updates if the tab was closed before completion.
    return;
  }

  if (options.resetMs > 0) {
    setTimeout(() => {
      void adapter.action.setBadgeText({ text: "", ...badgeTarget }).catch(() => undefined);
    }, options.resetMs);
  }
}

function buildPendingDraftFromContextMenu(
  info: ContextMenuClickInfo,
  tab?: ExtensionTab,
): PendingCaptureDraft | null {
  const now = new Date().toISOString();
  const menuId = String(info.menuItemId);

  if (menuId === CONTEXT_MENU_IDS.SAVE_SELECTION) {
    const selectedText = (info.selectionText ?? "").trim();
    if (selectedText.length === 0) {
      return null;
    }
    const payload = buildSelectionNotePayload({
      selectedText,
      pageTitle: tab?.title ?? null,
      pageUrl: info.pageUrl ?? tab?.url ?? null,
    });
    return {
      mode: "selection",
      title: payload.title,
      url: payload.url,
      description: payload.description,
      notes: payload.notes,
      selectedText,
      resourceTypeSlug: "note",
      capturedAt: now,
    };
  }

  if (menuId === CONTEXT_MENU_IDS.SAVE_LINK) {
    const linkUrl = info.linkUrl?.trim() ?? "";
    if (!isCapturablePageUrl(linkUrl)) {
      return null;
    }
    return {
      mode: "page",
      title: clampTitle(info.selectionText ?? "", hostnameFallback(linkUrl)),
      url: linkUrl,
      description: null,
      notes: null,
      selectedText: null,
      resourceTypeSlug: "bookmark",
      capturedAt: now,
    };
  }

  if (menuId === CONTEXT_MENU_IDS.SAVE_PAGE) {
    const pageUrl = (info.pageUrl ?? tab?.url ?? "").trim();
    if (!isCapturablePageUrl(pageUrl)) {
      return null;
    }
    return {
      mode: "page",
      title: clampTitle(tab?.title ?? "", hostnameFallback(pageUrl)),
      url: pageUrl,
      description: null,
      notes: null,
      selectedText: null,
      resourceTypeSlug: "bookmark",
      capturedAt: now,
    };
  }

  return null;
}

/**
 * Registers all MV3 background listeners (context menus, runtime messages, keyboard commands)
 * against the supplied cross-browser `ExtensionBrowserAdapter`.
 */
export function registerExtensionBackgroundHandlers(
  adapter: ExtensionBrowserAdapter,
  options: RegisterBackgroundHandlersOptions = {},
): RegisteredBackgroundController {
  const badgeResetMs = options.badgeResetMs ?? 2500;
  const createClient =
    options.createClient ??
    ((config: { readonly serverUrl: string; readonly apiToken: string }) =>
      new ExtensionApiClient({
        serverUrl: config.serverUrl,
        apiToken: config.apiToken,
        fetch: options.fetch,
      }));

  async function setupContextMenus(): Promise<void> {
    try {
      await adapter.contextMenus.removeAll();
    } catch {
      // Ignore removeAll failures during initial registration.
    }

    const items = [
      {
        id: CONTEXT_MENU_IDS.SAVE_PAGE,
        title: "Save page to ResourceVault",
        contexts: ["page"] as const,
      },
      {
        id: CONTEXT_MENU_IDS.SAVE_SELECTION,
        title: "Save selected text to ResourceVault",
        contexts: ["selection"] as const,
      },
      {
        id: CONTEXT_MENU_IDS.SAVE_LINK,
        title: "Save link to ResourceVault",
        contexts: ["link"] as const,
      },
    ];

    for (const item of items) {
      try {
        await adapter.contextMenus.create(item);
      } catch {
        // Ignore duplicate menu ID races during rapid service worker reloads.
      }
    }
  }

  async function handleContextMenuClick(
    info: ContextMenuClickInfo,
    tab?: ExtensionTab,
  ): Promise<ContextMenuSaveResult> {
    const menuId = String(info.menuItemId);
    const tabId = tab?.id;

    if (
      menuId !== CONTEXT_MENU_IDS.SAVE_PAGE &&
      menuId !== CONTEXT_MENU_IDS.SAVE_SELECTION &&
      menuId !== CONTEXT_MENU_IDS.SAVE_LINK
    ) {
      return { ok: false, reason: "unknown_menu" };
    }

    const state = await loadExtensionState(adapter.storageLocal);
    if (!state.apiToken || !state.workspaceId) {
      const pendingDraft = buildPendingDraftFromContextMenu(info, tab);
      if (pendingDraft) {
        await savePendingDraft(adapter.storageLocal, pendingDraft);
      }
      await flashBadge(adapter, {
        text: "!",
        color: BADGE_COLORS.ERROR,
        tabId,
        resetMs: badgeResetMs,
      });
      return {
        ok: false,
        reason: "unauthenticated",
        error: "Connect your ResourceVault server in the extension popup before saving.",
      };
    }

    const client = createClient({
      serverUrl: state.serverUrl,
      apiToken: state.apiToken,
    });

    try {
      let created: ResourceDto;

      if (menuId === CONTEXT_MENU_IDS.SAVE_PAGE) {
        const pageUrl = (info.pageUrl ?? tab?.url ?? "").trim();
        if (!isCapturablePageUrl(pageUrl)) {
          await flashBadge(adapter, {
            text: "!",
            color: BADGE_COLORS.ERROR,
            tabId,
            resetMs: badgeResetMs,
          });
          return {
            ok: false,
            reason: "invalid_url",
            error: "Only http:// and https:// pages can be saved to ResourceVault.",
          };
        }

        created = await client.createResource(state.workspaceId, {
          title: clampTitle(tab?.title ?? "", hostnameFallback(pageUrl)),
          url: pageUrl,
          resourceTypeSlug: "bookmark",
          faviconUrl: isCapturablePageUrl(tab?.favIconUrl) ? tab?.favIconUrl : null,
          metadata: {
            captureSource: "extension_context_menu_page",
          },
        });
      } else if (menuId === CONTEXT_MENU_IDS.SAVE_LINK) {
        const linkUrl = (info.linkUrl ?? "").trim();
        if (!isCapturablePageUrl(linkUrl)) {
          await flashBadge(adapter, {
            text: "!",
            color: BADGE_COLORS.ERROR,
            tabId,
            resetMs: badgeResetMs,
          });
          return {
            ok: false,
            reason: "invalid_url",
            error: "Only http:// and https:// links can be saved to ResourceVault.",
          };
        }

        const sourceUrl = isCapturablePageUrl(info.pageUrl ?? tab?.url)
          ? (info.pageUrl ?? tab?.url ?? "").trim()
          : undefined;

        created = await client.createResource(state.workspaceId, {
          title: clampTitle(info.selectionText ?? "", hostnameFallback(linkUrl)),
          url: linkUrl,
          resourceTypeSlug: "bookmark",
          metadata: {
            captureSource: "extension_context_menu_link",
            ...(sourceUrl ? { sourceUrl } : {}),
          },
        });
      } else {
        const selectedText = (info.selectionText ?? "").trim();
        if (selectedText.length === 0) {
          await flashBadge(adapter, {
            text: "!",
            color: BADGE_COLORS.ERROR,
            tabId,
            resetMs: badgeResetMs,
          });
          return {
            ok: false,
            reason: "empty_selection",
            error: "Select text on the page before saving a selection note.",
          };
        }

        const payload = buildSelectionNotePayload({
          selectedText,
          pageTitle: tab?.title ?? null,
          pageUrl: info.pageUrl ?? tab?.url ?? null,
        });

        created = await client.createResource(state.workspaceId, payload);
      }

      await flashBadge(adapter, {
        text: "✓",
        color: BADGE_COLORS.SUCCESS,
        tabId,
        resetMs: badgeResetMs,
      });

      // Trigger incremental sync after save without failing the save if sync encounters an issue.
      await syncExtensionWorkspace({
        client,
        storage: adapter.storageLocal,
        workspaceId: state.workspaceId,
      }).catch(() => undefined);

      return { ok: true, resource: created };
    } catch (error) {
      await flashBadge(adapter, {
        text: "!",
        color: BADGE_COLORS.ERROR,
        tabId,
        resetMs: badgeResetMs,
      });

      const message =
        error instanceof ExtensionApiError
          ? error.message
          : redactExtensionSecret(
              error instanceof Error ? error.message : "Failed to save to ResourceVault.",
              state.apiToken,
            );

      return {
        ok: false,
        reason: "api_error",
        error: message,
      };
    }
  }

  async function captureSelectionDraftFromActiveTab(): Promise<PendingCaptureDraft | null> {
    const metadata = await extractActiveTabMetadata(adapter);
    if (!metadata) {
      return null;
    }

    const now = new Date().toISOString();
    if (metadata.selectedText.trim().length > 0) {
      const payload = buildSelectionNotePayload({
        selectedText: metadata.selectedText,
        pageTitle: metadata.title || null,
        pageUrl: metadata.isCapturable ? metadata.url : null,
      });
      const draft: PendingCaptureDraft = {
        mode: "selection",
        title: payload.title,
        url: payload.url,
        description: payload.description,
        notes: payload.notes,
        selectedText: metadata.selectedText.trim(),
        resourceTypeSlug: "note",
        capturedAt: now,
      };
      await savePendingDraft(adapter.storageLocal, draft);
      return draft;
    }

    if (metadata.isCapturable) {
      const draft: PendingCaptureDraft = {
        mode: "page",
        title: clampTitle(metadata.title, hostnameFallback(metadata.url)),
        url: metadata.url,
        description: metadata.description || null,
        notes: null,
        selectedText: null,
        resourceTypeSlug: "bookmark",
        capturedAt: now,
      };
      await savePendingDraft(adapter.storageLocal, draft);
      return draft;
    }

    return null;
  }

  async function handleRuntimeMessage(message: unknown): Promise<ExtensionRuntimeResponse> {
    if (!message || typeof message !== "object" || !("type" in message)) {
      return { ok: false, error: "Unsupported message payload." };
    }

    const typed = message as ExtensionRuntimeMessage;

    if (typed.type === "SAVE_CURRENT_SELECTION_DRAFT") {
      try {
        if (typed.draft) {
          await savePendingDraft(adapter.storageLocal, typed.draft);
          return { ok: true, draft: typed.draft };
        }
        const draft = await captureSelectionDraftFromActiveTab();
        if (!draft) {
          return { ok: false, error: "No capturable active tab or text selection was found." };
        }
        return { ok: true, draft };
      } catch (error) {
        return {
          ok: false,
          error: redactExtensionSecret(
            error instanceof Error ? error.message : "Failed to save capture draft.",
          ),
        };
      }
    }

    if (typed.type === "SYNC_NOW") {
      const state = await loadExtensionState(adapter.storageLocal);
      if (!state.apiToken || !state.workspaceId) {
        return {
          ok: false,
          error: "Not connected to a ResourceVault server.",
        };
      }
      const client = createClient({
        serverUrl: state.serverUrl,
        apiToken: state.apiToken,
      });
      const result = await syncExtensionWorkspace({
        client,
        storage: adapter.storageLocal,
        workspaceId: state.workspaceId,
        forceFull: Boolean(typed.forceFull),
      });
      return { ok: true, result };
    }

    return { ok: false, error: "Unknown extension background message type." };
  }

  async function handleCommand(
    command: string,
    tab?: ExtensionTab,
  ): Promise<PendingCaptureDraft | null> {
    if (command !== EXTENSION_COMMANDS.SAVE_SELECTION) {
      return null;
    }

    const draft = await captureSelectionDraftFromActiveTab();

    let popupOpened = false;
    if (typeof adapter.action.openPopup === "function") {
      try {
        const result = await adapter.action.openPopup();
        popupOpened = result !== false;
      } catch {
        popupOpened = false;
      }
    }

    if (draft && !popupOpened) {
      await flashBadge(adapter, {
        text: "●",
        color: BADGE_COLORS.INFO,
        tabId: tab?.id,
        resetMs: badgeResetMs > 0 ? Math.max(badgeResetMs, 4000) : 0,
      });
      await adapter.action
        .setTitle?.({
          title: "Selection captured — click ResourceVault to review and save",
          ...(tab?.id !== undefined ? { tabId: tab.id } : {}),
        })
        .catch(() => undefined);
    }

    return draft;
  }

  adapter.runtime.onInstalled.addListener(() => {
    void setupContextMenus();
  });

  adapter.runtime.onStartup.addListener(() => {
    void setupContextMenus();
  });

  adapter.contextMenus.onClicked.addListener((info, tab) => {
    void handleContextMenuClick(info, tab);
  });

  adapter.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== "object" || !("type" in message)) {
      return false;
    }
    void handleRuntimeMessage(message).then(
      (response) => sendResponse(response),
      (error) =>
        sendResponse({
          ok: false,
          error: redactExtensionSecret(
            error instanceof Error ? error.message : "Background handler failed.",
          ),
        }),
    );
    return true;
  });

  adapter.commands?.onCommand.addListener((command, tab) => {
    void handleCommand(command, tab);
  });

  return {
    setupContextMenus,
    handleContextMenuClick,
    handleRuntimeMessage,
    handleCommand,
  };
}

if (hasBrowserExtensionRuntime()) {
  registerExtensionBackgroundHandlers(resolveBrowserAdapter());
}
