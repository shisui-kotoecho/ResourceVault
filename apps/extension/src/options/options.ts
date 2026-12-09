import {
  DEFAULT_SERVER_URL,
  ExtensionApiClient,
  normalizeServerOriginPattern,
  redactExtensionSecret,
  validateExtensionConfig,
  validateExtensionServerUrl,
} from "../lib/api-client";
import { resolveBrowserAdapter, type ExtensionBrowserAdapter } from "../lib/browser-api";
import {
  clearChildren,
  createEl,
  createSvgIcon,
  formatSyncTimestamp,
  preserveFocusAroundRender,
} from "../lib/dom";
import {
  clearExtensionAuth,
  loadExtensionState,
  saveExtensionConfig,
  type ExtensionStorageState,
} from "../lib/storage";
import { syncExtensionWorkspace } from "../lib/sync";

interface OptionsViewState {
  storageState: ExtensionStorageState;
  serverUrlInput: string;
  tokenInput: string;
  showToken: boolean;
  hostOriginPattern: string | null;
  hostPermissionGranted: boolean;
  busyAction: "connect" | "test" | "grant" | "disconnect" | null;
  errorMessage: string | null;
  successMessage: string | null;
}

class OptionsController {
  private readonly root: HTMLElement;
  private readonly adapter: ExtensionBrowserAdapter;
  private permissionRowEl: HTMLElement | null = null;
  private state!: OptionsViewState;

  constructor(root: HTMLElement, adapter: ExtensionBrowserAdapter) {
    this.root = root;
    this.adapter = adapter;
  }

  async init(): Promise<void> {
    const storageState = await loadExtensionState(this.adapter.storageLocal);
    this.state = {
      storageState,
      serverUrlInput: storageState.serverUrl || DEFAULT_SERVER_URL,
      tokenInput: "",
      showToken: false,
      hostOriginPattern: null,
      hostPermissionGranted: false,
      busyAction: null,
      errorMessage: null,
      successMessage: null,
    };

    await this.refreshHostPermissionStatus();
    this.render();
  }

  private async refreshHostPermissionStatus(): Promise<void> {
    try {
      const originPattern = normalizeServerOriginPattern(this.state.serverUrlInput);
      this.state.hostOriginPattern = originPattern;
      this.state.hostPermissionGranted = await this.adapter.permissions
        .contains({ origins: [originPattern] })
        .catch(() => false);
    } catch {
      this.state.hostOriginPattern = null;
      this.state.hostPermissionGranted = false;
    }
  }

  private isConnected(): boolean {
    return Boolean(this.state.storageState.apiToken && this.state.storageState.workspaceId);
  }

  private async handleGrantPermission(): Promise<void> {
    if (this.state.busyAction) {
      return;
    }

    let originPattern: string;
    try {
      originPattern = normalizeServerOriginPattern(this.state.serverUrlInput);
    } catch (error) {
      this.state.errorMessage =
        error instanceof Error
          ? error.message
          : "Enter a valid http:// or https:// server URL first.";
      this.render();
      return;
    }

    // Call permissions.request synchronously inside the click gesture before any await or DOM re-render.
    const permissionPromise = Promise.resolve(
      this.adapter.permissions.request({ origins: [originPattern] }),
    ).catch(() => false);

    this.state.errorMessage = null;
    this.state.successMessage = null;
    this.state.busyAction = "grant";
    this.render();

    try {
      const granted = await permissionPromise;
      this.state.hostOriginPattern = originPattern;
      this.state.hostPermissionGranted = granted;
      if (granted) {
        this.state.successMessage = `Host permission granted for ${originPattern}.`;
      } else {
        this.state.errorMessage = `Host permission for ${originPattern} was not granted.`;
      }
    } finally {
      this.state.busyAction = null;
      this.render();
    }
  }

  private async handleOpenConnectPage(): Promise<void> {
    this.state.errorMessage = null;
    try {
      const normalized = validateExtensionServerUrl(this.state.serverUrlInput);
      await this.adapter.tabs.create({ url: `${normalized}/extension/connect`, active: true });
    } catch (error) {
      this.state.errorMessage =
        error instanceof Error ? error.message : "Enter a valid http:// or https:// server URL.";
      this.render();
    }
  }

  private async handleConnectSave(event: Event): Promise<void> {
    event.preventDefault();
    if (this.state.busyAction) {
      return;
    }

    const candidateToken = this.state.tokenInput.trim() || this.state.storageState.apiToken || "";

    let validated: ReturnType<typeof validateExtensionConfig>;
    let originPattern: string;
    try {
      validated = validateExtensionConfig({
        serverUrl: this.state.serverUrlInput,
        apiToken: candidateToken,
      });
      originPattern = normalizeServerOriginPattern(validated.serverUrl);
    } catch (error) {
      this.state.errorMessage = redactExtensionSecret(
        error instanceof Error ? error.message : "Invalid server URL or Personal Access Token.",
        candidateToken,
      );
      this.state.successMessage = null;
      this.render();
      return;
    }

    // Call permissions.request synchronously inside the submit gesture (never await permissions.contains first).
    const permissionPromise = Promise.resolve(
      this.adapter.permissions.request({ origins: [originPattern] }),
    ).catch(() => false);

    this.state.errorMessage = null;
    this.state.successMessage = null;
    this.state.busyAction = "connect";
    this.render();

    try {
      const granted = await permissionPromise;
      this.state.hostOriginPattern = originPattern;
      this.state.hostPermissionGranted = granted;

      if (!granted) {
        throw new Error(
          `Host permission for ${originPattern} is required to connect to your ResourceVault server.`,
        );
      }

      const client = new ExtensionApiClient({
        serverUrl: validated.serverUrl,
        apiToken: validated.apiToken,
      });

      const profile = await client.getMe();
      const targetWorkspace =
        profile.workspaces.find((ws) => ws.id === profile.tokenWorkspaceId) ??
        profile.workspaces[0];

      if (!targetWorkspace) {
        throw new Error("No accessible workspace was found for this Personal Access Token.");
      }

      await saveExtensionConfig(this.adapter.storageLocal, {
        serverUrl: validated.serverUrl,
        apiToken: validated.apiToken,
        workspaceId: targetWorkspace.id,
        workspaceName: targetWorkspace.name,
        userEmail: profile.email,
        tokenScopes: profile.tokenScopes,
      });

      const syncResult = await syncExtensionWorkspace({
        client,
        storage: this.adapter.storageLocal,
        workspaceId: targetWorkspace.id,
        forceFull: true,
      });

      this.state.storageState = await loadExtensionState(this.adapter.storageLocal);
      this.state.serverUrlInput = this.state.storageState.serverUrl;
      this.state.tokenInput = "";

      if (syncResult.status === "synced") {
        this.state.successMessage = `Connected to "${targetWorkspace.name}" as ${profile.email} (${syncResult.collections.length} collections, ${syncResult.tags.length} tags synced).`;
      } else {
        this.state.successMessage = `Connected to "${targetWorkspace.name}" as ${profile.email}.`;
        if (syncResult.errorMessage) {
          this.state.errorMessage = syncResult.errorMessage;
        }
      }
    } catch (error) {
      this.state.errorMessage = redactExtensionSecret(
        error instanceof Error ? error.message : "Failed to save configuration.",
        candidateToken,
      );
    } finally {
      this.state.busyAction = null;
      this.render();
    }
  }

  private async handleTestConnectionAndSync(): Promise<void> {
    if (this.state.busyAction || !this.isConnected()) {
      return;
    }

    this.state.errorMessage = null;
    this.state.successMessage = null;
    this.state.busyAction = "test";
    this.render();

    const { serverUrl, apiToken, workspaceId } = this.state.storageState;
    try {
      const client = new ExtensionApiClient({
        serverUrl,
        apiToken: apiToken!,
      });

      const profile = await client.getMe();
      const resolvedWorkspace =
        profile.workspaces.find((ws) => ws.id === (profile.tokenWorkspaceId ?? workspaceId)) ??
        profile.workspaces[0];

      if (!resolvedWorkspace) {
        throw new Error("Token is valid, but no accessible workspace was returned.");
      }

      await saveExtensionConfig(this.adapter.storageLocal, {
        serverUrl,
        apiToken: apiToken!,
        workspaceId: resolvedWorkspace.id,
        workspaceName: resolvedWorkspace.name,
        userEmail: profile.email,
        tokenScopes: profile.tokenScopes,
      });

      const syncResult = await syncExtensionWorkspace({
        client,
        storage: this.adapter.storageLocal,
        workspaceId: resolvedWorkspace.id,
        forceFull: true,
      });

      this.state.storageState = await loadExtensionState(this.adapter.storageLocal);
      await this.refreshHostPermissionStatus();

      if (syncResult.status === "synced") {
        this.state.successMessage = `Connection verified! Synced #${syncResult.latestSeq ?? 0} (${syncResult.collections.length} collections, ${syncResult.tags.length} tags).`;
      } else {
        this.state.errorMessage =
          syncResult.errorMessage ?? `Sync finished with status "${syncResult.status}".`;
      }
    } catch (error) {
      this.state.errorMessage = redactExtensionSecret(
        error instanceof Error ? error.message : "Connection test failed.",
        apiToken ?? undefined,
      );
    } finally {
      this.state.busyAction = null;
      this.render();
    }
  }

  private async handleDisconnect(): Promise<void> {
    if (this.state.busyAction) {
      return;
    }

    this.state.errorMessage = null;
    this.state.successMessage = null;
    this.state.busyAction = "disconnect";
    this.render();

    try {
      this.state.storageState = await clearExtensionAuth(this.adapter.storageLocal, {
        keepServerUrl: true,
      });
      this.state.tokenInput = "";
      this.state.successMessage =
        "Disconnected. Stored Personal Access Token and cached workspace data were wiped from storage.local.";
    } catch (error) {
      this.state.errorMessage =
        error instanceof Error ? error.message : "Failed to disconnect extension.";
    } finally {
      this.state.busyAction = null;
      this.render();
    }
  }

  private renderHeader(): HTMLElement {
    const header = createEl("header", { className: "options-header" });
    const inner = createEl("div", { className: "options-header-inner" });

    const brand = createEl("div", { className: "brand-group" });
    const orb = createEl("div", { className: "brand-orb" });
    orb.appendChild(createSvgIcon("vault", 16));
    brand.appendChild(orb);

    const titles = createEl("div");
    titles.appendChild(
      createEl("h1", { className: "brand-title", text: "ResourceVault Extension" }),
    );
    titles.appendChild(
      createEl("p", {
        className: "brand-sub",
        text: "Zero-password, self-host-first browser clipper settings",
      }),
    );
    brand.appendChild(titles);
    inner.appendChild(brand);

    const openBtn = createEl("button", {
      className: "btn-secondary",
      attrs: { type: "button" },
    });
    openBtn.appendChild(createSvgIcon("external", 13));
    openBtn.appendChild(createEl("span", { text: "Open ResourceVault" }));
    openBtn.addEventListener("click", () => {
      try {
        const url = validateExtensionServerUrl(this.state.serverUrlInput);
        void this.adapter.tabs.create({ url, active: true });
      } catch {
        void this.adapter.tabs.create({ url: this.state.storageState.serverUrl, active: true });
      }
    });
    inner.appendChild(openBtn);

    header.appendChild(inner);
    return header;
  }

  private renderConnectionStatusCard(): HTMLElement {
    const connected = this.isConnected();
    const s = this.state.storageState;

    const card = createEl("section", { className: "card" });
    const header = createEl("div", { className: "card-header" });
    const headerLeft = createEl("div");
    headerLeft.appendChild(
      createEl("h2", { className: "card-title", text: "Connection & Sync Status" }),
    );
    headerLeft.appendChild(
      createEl("p", {
        className: "card-subtitle",
        text: "Device-local connection profile stored exclusively in browser storage.local.",
      }),
    );

    const badge = createEl("span", {
      className: "status-badge",
      text: connected ? "Connected" : "Not Connected",
      attrs: { "data-state": connected ? "connected" : "disconnected" },
    });

    header.appendChild(headerLeft);
    header.appendChild(badge);
    card.appendChild(header);

    const grid = createEl("div", { className: "status-grid" });

    const addStat = (label: string, value: string) => {
      const box = createEl("div", { className: "stat-item" });
      box.appendChild(createEl("span", { className: "stat-label", text: label }));
      box.appendChild(createEl("span", { className: "stat-value", text: value }));
      grid.appendChild(box);
    };

    addStat("Connected Account", s.userEmail ?? "—");
    addStat("Workspace", s.workspaceName ? `${s.workspaceName}` : "—");
    addStat("Last Sync Sequence", s.lastSyncSeq !== null ? `#${s.lastSyncSeq}` : "Not synced yet");
    addStat("Last Synced At", formatSyncTimestamp(s.lastSyncedAt));
    card.appendChild(grid);

    if (connected) {
      const scopesWrap = createEl("div", { className: "field" });
      scopesWrap.appendChild(
        createEl("div", { className: "field-label", text: "Active Token Scopes" }),
      );
      const scopeList = createEl("div", { className: "scope-list" });
      const scopes = s.tokenScopes ?? [];
      if (scopes.length === 0) {
        scopeList.appendChild(
          createEl("span", {
            className: "card-subtitle",
            text: "No explicit scopes reported.",
          }),
        );
      } else {
        for (const scope of scopes) {
          scopeList.appendChild(createEl("span", { className: "scope-pill", text: scope }));
        }
      }
      scopesWrap.appendChild(scopeList);
      card.appendChild(scopesWrap);
    }

    const actions = createEl("div", { className: "button-row" });

    const testBtn = createEl("button", {
      className: "btn-secondary",
      attrs: { type: "button" },
    });
    testBtn.disabled = !connected || this.state.busyAction !== null;
    testBtn.appendChild(createSvgIcon("sync", 13));
    testBtn.appendChild(
      createEl("span", {
        text: this.state.busyAction === "test" ? "Testing & Syncing…" : "Test Connection & Sync",
      }),
    );
    testBtn.addEventListener("click", () => {
      void this.handleTestConnectionAndSync();
    });

    const disconnectBtn = createEl("button", {
      className: "btn-danger",
      text: this.state.busyAction === "disconnect" ? "Disconnecting…" : "Disconnect (Clear Token)",
      attrs: { type: "button" },
    });
    disconnectBtn.disabled = !connected || this.state.busyAction !== null;
    disconnectBtn.addEventListener("click", () => {
      void this.handleDisconnect();
    });

    actions.appendChild(testBtn);
    actions.appendChild(disconnectBtn);
    card.appendChild(actions);

    return card;
  }

  private renderConfigurationCard(): HTMLElement {
    const form = createEl("form", { className: "card" });
    form.addEventListener("submit", (event) => {
      void this.handleConnectSave(event);
    });

    const header = createEl("div", { className: "card-header" });
    const headerLeft = createEl("div");
    headerLeft.appendChild(
      createEl("h2", { className: "card-title", text: "Server & Personal Access Token" }),
    );
    headerLeft.appendChild(
      createEl("p", {
        className: "card-subtitle",
        text: "Point the extension at your self-hosted or cloud ResourceVault URL and paste a scoped PAT.",
      }),
    );
    header.appendChild(headerLeft);
    form.appendChild(header);

    // Server URL input
    const serverField = createEl("div", { className: "field" });
    serverField.appendChild(
      createEl("label", {
        className: "field-label",
        text: "ResourceVault Server URL",
        attrs: { for: "rv-opt-server" },
      }),
    );
    const serverInput = createEl("input", {
      className: "input",
      attrs: {
        id: "rv-opt-server",
        type: "url",
        placeholder: "http://localhost:3000",
        required: "true",
        autocomplete: "off",
        spellcheck: "false",
      },
    });
    serverInput.value = this.state.serverUrlInput;
    serverInput.addEventListener("input", () => {
      this.state.serverUrlInput = serverInput.value;
    });
    serverInput.addEventListener("blur", () => {
      void this.refreshHostPermissionStatus().then(() => this.updatePermissionRowInPlace());
    });
    serverField.appendChild(serverInput);
    form.appendChild(serverField);

    // Dynamic host permission status + grant button (patched in-place on blur to never steal focus)
    const permRow = createEl("div", { className: "permission-row" });
    this.permissionRowEl = permRow;
    this.populatePermissionRow(permRow);
    form.appendChild(permRow);

    // Open /extension/connect button
    const connectPageRow = createEl("div", { className: "button-row" });
    const openConnectBtn = createEl("button", {
      className: "btn-secondary",
      attrs: { type: "button" },
    });
    openConnectBtn.appendChild(createSvgIcon("external", 13));
    openConnectBtn.appendChild(createEl("span", { text: "Open /extension/connect" }));
    openConnectBtn.addEventListener("click", () => {
      void this.handleOpenConnectPage();
    });
    connectPageRow.appendChild(openConnectBtn);
    form.appendChild(connectPageRow);

    // Scoped Personal Access Token input (NEVER user password)
    const tokenField = createEl("div", { className: "field" });
    const tokenLabel = createEl("label", {
      className: "field-label",
      text: "Scoped Personal Access Token",
      attrs: { for: "rv-opt-token" },
    });
    tokenLabel.appendChild(
      createEl("span", {
        className: "field-hint",
        text: this.isConnected() ? "Leave blank to keep existing token" : "Starts with rv_live_...",
      }),
    );

    const tokenRow = createEl("div", { className: "input-row" });
    const tokenInput = createEl("input", {
      className: "input",
      attrs: {
        id: "rv-opt-token",
        type: this.state.showToken ? "text" : "password",
        placeholder: this.isConnected()
          ? "rv_live_•••••••• (enter new token to rotate)"
          : "rv_live_...",
        autocomplete: "off",
        spellcheck: "false",
        "data-credential-kind": "personal-access-token",
      },
    });
    tokenInput.value = this.state.tokenInput;
    tokenInput.addEventListener("input", () => {
      this.state.tokenInput = tokenInput.value;
    });

    const toggleVisBtn = createEl("button", {
      className: "btn-secondary",
      attrs: {
        type: "button",
        title: this.state.showToken ? "Hide token" : "Show token",
        "aria-label": this.state.showToken ? "Hide token" : "Show token",
      },
    });
    toggleVisBtn.appendChild(createSvgIcon(this.state.showToken ? "eye-off" : "eye", 14));
    toggleVisBtn.addEventListener("click", () => {
      this.state.showToken = !this.state.showToken;
      this.render();
    });

    tokenRow.appendChild(tokenInput);
    tokenRow.appendChild(toggleVisBtn);
    tokenField.appendChild(tokenLabel);
    tokenField.appendChild(tokenRow);
    form.appendChild(tokenField);

    form.appendChild(
      createEl("p", {
        className: "security-box",
        text: "Security policy: ResourceVault never asks for or stores user passwords in the extension. Personal Access Tokens are persisted strictly in device-local storage.local (never synced to browser cloud profiles) and transmitted only to your configured server origin.",
      }),
    );

    const submitRow = createEl("div", { className: "button-row" });
    const saveBtn = createEl("button", {
      className: "btn-primary",
      text: this.state.busyAction === "connect" ? "Connecting & Syncing…" : "Save & Connect",
      attrs: { type: "submit" },
    });
    saveBtn.disabled = this.state.busyAction !== null;
    submitRow.appendChild(saveBtn);
    form.appendChild(submitRow);

    return form;
  }

  private populatePermissionRow(permRow: HTMLElement): void {
    clearChildren(permRow);
    const permLeft = createEl("div");
    const permLabel = createEl("div", { className: "permission-text" });
    if (this.state.hostOriginPattern) {
      permLabel.appendChild(
        createEl("span", {
          text: this.state.hostPermissionGranted
            ? "Host permission granted for "
            : "Host permission not yet granted for ",
        }),
      );
      permLabel.appendChild(
        createEl("span", {
          className: "permission-origin",
          text: this.state.hostOriginPattern,
        }),
      );
    } else {
      permLabel.textContent =
        "Enter a valid http:// or https:// server URL to check host permission.";
    }
    permLeft.appendChild(permLabel);
    permRow.appendChild(permLeft);

    const permBadgeOrBtn = createEl("div", { className: "button-row" });
    if (this.state.hostPermissionGranted) {
      permBadgeOrBtn.appendChild(
        createEl("span", {
          className: "status-badge",
          text: "Granted",
          attrs: { "data-state": "connected" },
        }),
      );
    } else {
      const grantBtn = createEl("button", {
        className: "btn-secondary",
        text: this.state.busyAction === "grant" ? "Requesting…" : "Grant Host Permission",
        attrs: { type: "button" },
      });
      grantBtn.disabled = !this.state.hostOriginPattern || this.state.busyAction !== null;
      grantBtn.addEventListener("click", () => {
        void this.handleGrantPermission();
      });
      permBadgeOrBtn.appendChild(grantBtn);
    }
    permRow.appendChild(permBadgeOrBtn);
  }

  private updatePermissionRowInPlace(): void {
    if (this.permissionRowEl && this.root.contains(this.permissionRowEl)) {
      this.populatePermissionRow(this.permissionRowEl);
    }
  }

  private render(): void {
    preserveFocusAroundRender(this.root, () => {
      clearChildren(this.root);
      this.root.appendChild(this.renderHeader());

      const main = createEl("main", { className: "options-main" });

      if (this.state.errorMessage) {
        main.appendChild(
          createEl("div", { className: "banner banner-error", text: this.state.errorMessage }),
        );
      }

      if (this.state.successMessage) {
        main.appendChild(
          createEl("div", { className: "banner banner-success", text: this.state.successMessage }),
        );
      }

      main.appendChild(this.renderConnectionStatusCard());
      main.appendChild(this.renderConfigurationCard());
      this.root.appendChild(main);
    });
  }
}

function bootstrapOptions(): void {
  const root = document.getElementById("options-app");
  if (!root) {
    return;
  }
  const adapter = resolveBrowserAdapter();
  const controller = new OptionsController(root, adapter);
  void controller.init();
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bootstrapOptions, { once: true });
  } else {
    bootstrapOptions();
  }
}
