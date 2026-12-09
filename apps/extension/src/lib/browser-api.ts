/**
 * Cross-browser Manifest V3 WebExtensions API adapter.
 *
 * Normalizes Firefox (`globalThis.browser`, Promise-based) and Chromium
 * (`globalThis.chrome`, Promise/callback hybrid) behind clean injectable
 * TypeScript interfaces so every extension module stays 100% unit-testable in Node.
 *
 * Security invariant: intentionally exposes ONLY `storage.local` (never `storage.sync`)
 * so Personal Access Tokens and workspace metadata never leak to cloud browser profiles.
 */

export interface StorageAreaLike {
  get(
    keys?: string | readonly string[] | Record<string, unknown> | null,
  ): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | readonly string[]): Promise<void>;
}

export interface ExtensionTab {
  readonly id?: number;
  readonly url?: string;
  readonly title?: string;
  readonly favIconUrl?: string;
  readonly active?: boolean;
  readonly windowId?: number;
}

export type ContextMenuContextType = "page" | "selection" | "link" | "action" | "all";

export interface ContextMenuCreateProperties {
  readonly id: string;
  readonly title: string;
  readonly contexts: readonly ContextMenuContextType[];
}

export interface ContextMenuClickInfo {
  readonly menuItemId: string | number;
  readonly pageUrl?: string;
  readonly linkUrl?: string;
  readonly selectionText?: string;
  readonly frameUrl?: string;
}

export interface ExtensionMessageSender {
  readonly id?: string;
  readonly url?: string;
  readonly tab?: ExtensionTab;
}

export interface ExtensionPermissionsRequest {
  readonly origins?: readonly string[];
  readonly permissions?: readonly string[];
}

export interface ExtensionEvent<TListener extends (...args: never[]) => unknown> {
  addListener(listener: TListener): void;
  removeListener?(listener: TListener): void;
}

export interface ExtensionBrowserAdapter {
  readonly storageLocal: StorageAreaLike;
  readonly tabs: {
    query(queryInfo: {
      readonly active?: boolean;
      readonly currentWindow?: boolean;
    }): Promise<ExtensionTab[]>;
    create(createProperties: {
      readonly url: string;
      readonly active?: boolean;
    }): Promise<ExtensionTab>;
  };
  readonly scripting: {
    executeScript<T = unknown>(injection: {
      readonly target: { readonly tabId: number };
      readonly func: () => T;
    }): Promise<Array<{ readonly result?: T }>>;
  };
  readonly contextMenus: {
    removeAll(): Promise<void>;
    create(createProperties: ContextMenuCreateProperties): Promise<void>;
    readonly onClicked: ExtensionEvent<(info: ContextMenuClickInfo, tab?: ExtensionTab) => void>;
  };
  readonly permissions: {
    contains(permissions: ExtensionPermissionsRequest): Promise<boolean>;
    request(permissions: ExtensionPermissionsRequest): Promise<boolean>;
    remove?(permissions: ExtensionPermissionsRequest): Promise<boolean>;
  };
  readonly runtime: {
    readonly onInstalled: ExtensionEvent<(details: { readonly reason?: string }) => void>;
    readonly onStartup: ExtensionEvent<() => void>;
    readonly onMessage: ExtensionEvent<
      (
        message: unknown,
        sender: ExtensionMessageSender,
        sendResponse: (response?: unknown) => void,
      ) => boolean | void | Promise<unknown>
    >;
    sendMessage(message: unknown): Promise<unknown>;
    openOptionsPage(): Promise<void>;
    getURL(path: string): string;
    getManifest?(): { readonly version?: string; readonly name?: string };
  };
  readonly action: {
    setBadgeText(details: { readonly text: string; readonly tabId?: number }): Promise<void>;
    setBadgeBackgroundColor(details: {
      readonly color: string;
      readonly tabId?: number;
    }): Promise<void>;
    setTitle?(details: { readonly title: string; readonly tabId?: number }): Promise<void>;
    openPopup?(): Promise<boolean | void>;
  };
  readonly commands?: {
    readonly onCommand: ExtensionEvent<(command: string, tab?: ExtensionTab) => void>;
  };
}

interface RawBrowserNamespace {
  readonly runtime?: {
    readonly id?: string;
    readonly lastError?: { readonly message?: string };
    readonly onInstalled?: ExtensionEvent<(details: { readonly reason?: string }) => void>;
    readonly onStartup?: ExtensionEvent<() => void>;
    readonly onMessage?: ExtensionEvent<
      (
        message: unknown,
        sender: ExtensionMessageSender,
        sendResponse: (response?: unknown) => void,
      ) => boolean | void | Promise<unknown>
    >;
    sendMessage?: (...args: unknown[]) => unknown;
    openOptionsPage?: (...args: unknown[]) => unknown;
    getURL?: (path: string) => string;
    getManifest?: () => { readonly version?: string; readonly name?: string };
  };
  readonly storage?: {
    readonly local?: {
      get?: (...args: unknown[]) => unknown;
      set?: (...args: unknown[]) => unknown;
      remove?: (...args: unknown[]) => unknown;
    };
  };
  readonly tabs?: {
    query?: (...args: unknown[]) => unknown;
    create?: (...args: unknown[]) => unknown;
  };
  readonly scripting?: {
    executeScript?: (...args: unknown[]) => unknown;
  };
  readonly contextMenus?: {
    removeAll?: (...args: unknown[]) => unknown;
    create?: (...args: unknown[]) => unknown;
    readonly onClicked?: ExtensionEvent<(info: ContextMenuClickInfo, tab?: ExtensionTab) => void>;
  };
  readonly permissions?: {
    contains?: (...args: unknown[]) => unknown;
    request?: (...args: unknown[]) => unknown;
    remove?: (...args: unknown[]) => unknown;
  };
  readonly action?: {
    setBadgeText?: (...args: unknown[]) => unknown;
    setBadgeBackgroundColor?: (...args: unknown[]) => unknown;
    setTitle?: (...args: unknown[]) => unknown;
    openPopup?: (...args: unknown[]) => unknown;
  };
  readonly commands?: {
    readonly onCommand?: ExtensionEvent<(command: string, tab?: ExtensionTab) => void>;
  };
}

function getGlobalBrowserNamespaces(): {
  readonly browser?: RawBrowserNamespace;
  readonly chrome?: RawBrowserNamespace;
} {
  const scope = globalThis as unknown as {
    readonly browser?: RawBrowserNamespace;
    readonly chrome?: RawBrowserNamespace;
  };
  return {
    browser: scope.browser,
    chrome: scope.chrome,
  };
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    "then" in value &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

function createNoopEvent<
  TListener extends (...args: never[]) => unknown,
>(): ExtensionEvent<TListener> {
  return {
    addListener() {
      // No-op fallback when an optional API event is unavailable in a given environment.
    },
  };
}

function invokeNamespaceMethod<T>(
  namespace: RawBrowserNamespace,
  target: unknown,
  fn: ((...args: unknown[]) => unknown) | undefined,
  args: readonly unknown[],
  preferPromise: boolean,
): Promise<T> {
  if (typeof fn !== "function") {
    return Promise.reject(new Error("Requested WebExtension API method is not available."));
  }

  if (preferPromise) {
    try {
      const result = fn.apply(target, [...args]);
      return Promise.resolve(result as T);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const settleResolve = (value: T) => {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    };
    const settleReject = (reason: unknown) => {
      if (!settled) {
        settled = true;
        reject(reason instanceof Error ? reason : new Error(String(reason)));
      }
    };

    try {
      const callback = (result: T) => {
        const lastError = namespace.runtime?.lastError;
        if (lastError) {
          settleReject(new Error(lastError.message ?? "WebExtension API call failed."));
          return;
        }
        settleResolve(result);
      };
      const maybePromise = fn.apply(target, [...args, callback]);
      if (isThenable(maybePromise)) {
        maybePromise.then(
          (val) => settleResolve(val as T),
          (err) => settleReject(err),
        );
      }
    } catch (error) {
      settleReject(error);
    }
  });
}

/**
 * Returns true when running inside a Chromium or Firefox extension runtime.
 */
export function hasBrowserExtensionRuntime(): boolean {
  const { browser, chrome } = getGlobalBrowserNamespaces();
  return Boolean(browser?.runtime?.id || chrome?.runtime?.id);
}

/**
 * Resolves the active cross-browser WebExtensions API adapter (`browser.*` on Firefox,
 * `chrome.*` on Chromium-based browsers).
 */
export function resolveBrowserAdapter(): ExtensionBrowserAdapter {
  const { browser, chrome } = getGlobalBrowserNamespaces();
  const useFirefoxApi = Boolean(browser?.runtime);
  const raw = useFirefoxApi ? browser : chrome;

  if (!raw) {
    throw new Error(
      "No WebExtension runtime detected (expected globalThis.browser or globalThis.chrome).",
    );
  }

  const storageLocalRaw = raw.storage?.local;
  const tabsRaw = raw.tabs;
  const scriptingRaw = raw.scripting;
  const contextMenusRaw = raw.contextMenus;
  const permissionsRaw = raw.permissions;
  const runtimeRaw = raw.runtime;
  const actionRaw = raw.action;
  const commandsRaw = raw.commands;

  return {
    storageLocal: {
      async get(keys) {
        const args = keys === undefined ? [] : [keys];
        const result = await invokeNamespaceMethod<Record<string, unknown> | undefined>(
          raw,
          storageLocalRaw,
          storageLocalRaw?.get,
          args,
          useFirefoxApi,
        );
        return result ?? {};
      },
      async set(items) {
        await invokeNamespaceMethod<void>(
          raw,
          storageLocalRaw,
          storageLocalRaw?.set,
          [items],
          useFirefoxApi,
        );
      },
      async remove(keys) {
        await invokeNamespaceMethod<void>(
          raw,
          storageLocalRaw,
          storageLocalRaw?.remove,
          [keys],
          useFirefoxApi,
        );
      },
    },
    tabs: {
      async query(queryInfo) {
        const tabs = await invokeNamespaceMethod<ExtensionTab[] | undefined>(
          raw,
          tabsRaw,
          tabsRaw?.query,
          [queryInfo],
          useFirefoxApi,
        );
        return tabs ?? [];
      },
      async create(createProperties) {
        return invokeNamespaceMethod<ExtensionTab>(
          raw,
          tabsRaw,
          tabsRaw?.create,
          [createProperties],
          useFirefoxApi,
        );
      },
    },
    scripting: {
      async executeScript<T = unknown>(injection: {
        readonly target: { readonly tabId: number };
        readonly func: () => T;
      }) {
        const results = await invokeNamespaceMethod<Array<{ readonly result?: T }> | undefined>(
          raw,
          scriptingRaw,
          scriptingRaw?.executeScript,
          [injection],
          useFirefoxApi,
        );
        return results ?? [];
      },
    },
    contextMenus: {
      async removeAll() {
        await invokeNamespaceMethod<void>(
          raw,
          contextMenusRaw,
          contextMenusRaw?.removeAll,
          [],
          useFirefoxApi,
        );
      },
      async create(createProperties) {
        if (typeof contextMenusRaw?.create !== "function") {
          return;
        }
        if (useFirefoxApi) {
          await new Promise<void>((resolve, reject) => {
            try {
              const maybe = contextMenusRaw.create!(
                {
                  id: createProperties.id,
                  title: createProperties.title,
                  contexts: [...createProperties.contexts],
                },
                () => {
                  const lastError = raw.runtime?.lastError;
                  if (lastError) {
                    reject(new Error(lastError.message ?? "Failed to create context menu."));
                    return;
                  }
                  resolve();
                },
              );
              if (isThenable(maybe)) {
                maybe.then(
                  () => resolve(),
                  (err) => reject(err instanceof Error ? err : new Error(String(err))),
                );
              }
            } catch (error) {
              reject(error instanceof Error ? error : new Error(String(error)));
            }
          });
          return;
        }

        await new Promise<void>((resolve, reject) => {
          try {
            contextMenusRaw.create!(
              {
                id: createProperties.id,
                title: createProperties.title,
                contexts: [...createProperties.contexts],
              },
              () => {
                const lastError = raw.runtime?.lastError;
                if (lastError) {
                  reject(new Error(lastError.message ?? "Failed to create context menu."));
                  return;
                }
                resolve();
              },
            );
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        });
      },
      onClicked: contextMenusRaw?.onClicked ?? createNoopEvent(),
    },
    permissions: {
      async contains(permissions) {
        const result = await invokeNamespaceMethod<boolean>(
          raw,
          permissionsRaw,
          permissionsRaw?.contains,
          [permissions],
          useFirefoxApi,
        );
        return Boolean(result);
      },
      async request(permissions) {
        const result = await invokeNamespaceMethod<boolean>(
          raw,
          permissionsRaw,
          permissionsRaw?.request,
          [permissions],
          useFirefoxApi,
        );
        return Boolean(result);
      },
      async remove(permissions) {
        if (typeof permissionsRaw?.remove !== "function") {
          return false;
        }
        const result = await invokeNamespaceMethod<boolean>(
          raw,
          permissionsRaw,
          permissionsRaw.remove,
          [permissions],
          useFirefoxApi,
        );
        return Boolean(result);
      },
    },
    runtime: {
      onInstalled: runtimeRaw?.onInstalled ?? createNoopEvent(),
      onStartup: runtimeRaw?.onStartup ?? createNoopEvent(),
      onMessage: runtimeRaw?.onMessage ?? createNoopEvent(),
      async sendMessage(message) {
        return invokeNamespaceMethod<unknown>(
          raw,
          runtimeRaw,
          runtimeRaw?.sendMessage,
          [message],
          useFirefoxApi,
        );
      },
      async openOptionsPage() {
        await invokeNamespaceMethod<void>(
          raw,
          runtimeRaw,
          runtimeRaw?.openOptionsPage,
          [],
          useFirefoxApi,
        );
      },
      getURL(path) {
        if (typeof runtimeRaw?.getURL === "function") {
          return runtimeRaw.getURL(path);
        }
        return path;
      },
      getManifest() {
        return runtimeRaw?.getManifest?.() ?? {};
      },
    },
    action: {
      async setBadgeText(details) {
        await invokeNamespaceMethod<void>(
          raw,
          actionRaw,
          actionRaw?.setBadgeText,
          [details],
          useFirefoxApi,
        );
      },
      async setBadgeBackgroundColor(details) {
        await invokeNamespaceMethod<void>(
          raw,
          actionRaw,
          actionRaw?.setBadgeBackgroundColor,
          [details],
          useFirefoxApi,
        );
      },
      async setTitle(details) {
        if (typeof actionRaw?.setTitle !== "function") {
          return;
        }
        await invokeNamespaceMethod<void>(
          raw,
          actionRaw,
          actionRaw.setTitle,
          [details],
          useFirefoxApi,
        );
      },
      async openPopup() {
        if (typeof actionRaw?.openPopup !== "function") {
          return false;
        }
        try {
          const result = actionRaw.openPopup();
          if (isThenable(result)) {
            await result;
          }
          return true;
        } catch {
          // `action.openPopup` may reject when triggered outside a supported gesture or browser version.
          return false;
        }
      },
    },
    ...(commandsRaw?.onCommand ? { commands: { onCommand: commandsRaw.onCommand } } : {}),
  };
}

/**
 * Deterministic in-memory `StorageAreaLike` implementation for Node/Vitest unit & integration tests.
 */
export function createInMemoryStorageArea(
  initial: Record<string, unknown> = {},
): StorageAreaLike & { snapshot(): Record<string, unknown> } {
  const store = new Map<string, unknown>();
  for (const [key, value] of Object.entries(initial)) {
    store.set(key, structuredClone(value));
  }

  return {
    async get(keys) {
      if (keys === undefined || keys === null) {
        const all: Record<string, unknown> = {};
        for (const [key, value] of store.entries()) {
          all[key] = structuredClone(value);
        }
        return all;
      }

      if (typeof keys === "string") {
        if (!store.has(keys)) {
          return {};
        }
        return { [keys]: structuredClone(store.get(keys)) };
      }

      if (Array.isArray(keys)) {
        const result: Record<string, unknown> = {};
        for (const key of keys) {
          if (store.has(key)) {
            result[key] = structuredClone(store.get(key));
          }
        }
        return result;
      }

      const result: Record<string, unknown> = {};
      for (const [key, defaultValue] of Object.entries(keys)) {
        result[key] = store.has(key)
          ? structuredClone(store.get(key))
          : structuredClone(defaultValue);
      }
      return result;
    },
    async set(items) {
      for (const [key, value] of Object.entries(items)) {
        store.set(key, structuredClone(value));
      }
    },
    async remove(keys) {
      const list = typeof keys === "string" ? [keys] : keys;
      for (const key of list) {
        store.delete(key);
      }
    },
    snapshot() {
      const copy: Record<string, unknown> = {};
      for (const [key, value] of store.entries()) {
        copy[key] = structuredClone(value);
      }
      return copy;
    },
  };
}
