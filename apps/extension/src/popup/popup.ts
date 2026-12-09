import {
  TAG_TONES,
  type CollectionDto,
  type ResourceDto,
  type TagDto,
  type TagTone,
  type VersionConflictDetails,
} from "@rv/types";
import {
  DEFAULT_SERVER_URL,
  ExtensionApiClient,
  ExtensionApiError,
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
  normalizeTagTone,
  preserveFocusAroundRender,
} from "../lib/dom";
import {
  EXTENSION_RESOURCE_TYPE_OPTIONS,
  buildSelectionNotePayload,
  extractActiveTabMetadata,
  findMatchingSavedResource,
  isCapturablePageUrl,
  type ExtractedTabMetadata,
} from "../lib/page-extract";
import {
  consumePendingDraft,
  loadExtensionState,
  saveExtensionConfig,
  updateExtensionSyncCache,
  type ExtensionStorageState,
  type PendingCaptureDraft,
} from "../lib/storage";
import { syncExtensionWorkspace } from "../lib/sync";
import {
  validateCreateTagInput,
  validateResourceTitle,
  validateSafeHttpUrl,
} from "../lib/validation";

interface PopupViewState {
  storageState: ExtensionStorageState;
  tabMeta: ExtractedTabMetadata | null;
  pendingDraft: PendingCaptureDraft | null;
  mode: "page" | "selection";
  title: string;
  url: string;
  resourceTypeSlug: string;
  description: string;
  notes: string;
  selectedCollectionIds: Set<string>;
  selectedTagIds: Set<string>;
  isFavorite: boolean;
  newTagName: string;
  newTagTone: TagTone;
  creatingTag: boolean;
  duplicateResource: ResourceDto | null;
  editingResource: ResourceDto | null;
  editingExpectedVersion: number | null;
  conflictDetails: VersionConflictDetails<ResourceDto> | null;
  syncStatus: "idle" | "syncing" | "synced" | "offline" | "unauthorized" | "error";
  isSubmitting: boolean;
  errorMessage: string | null;
  successInfo: { readonly message: string; readonly resourceId?: string } | null;
  // Setup form state
  setupServerUrl: string;
  setupToken: string;
  showToken: boolean;
  isConnecting: boolean;
}

function getDomainForDuplicateLookup(rawUrl: string): string | null {
  if (!isCapturablePageUrl(rawUrl)) {
    return null;
  }
  try {
    return new URL(rawUrl.trim()).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

/**
 * Requests host permission synchronously inside a user input handler (never `await`ing
 * `permissions.contains()` first, which drops Firefox user-gesture activation).
 * Both Chrome and Firefox resolve `true` immediately without prompting if already granted.
 */
function requestOriginPermissionSynchronously(
  adapter: ExtensionBrowserAdapter,
  originPattern: string,
): Promise<boolean> {
  try {
    return Promise.resolve(adapter.permissions.request({ origins: [originPattern] })).catch(
      () => false,
    );
  } catch {
    return Promise.resolve(false);
  }
}

class PopupController {
  private readonly root: HTMLElement;
  private readonly adapter: ExtensionBrowserAdapter;
  private state!: PopupViewState;

  constructor(root: HTMLElement, adapter: ExtensionBrowserAdapter) {
    this.root = root;
    this.adapter = adapter;
  }

  async init(): Promise<void> {
    const storageState = await loadExtensionState(this.adapter.storageLocal);
    const tabMeta = await extractActiveTabMetadata(this.adapter).catch(() => null);
    const pendingDraft =
      storageState.apiToken && storageState.workspaceId
        ? await consumePendingDraft(this.adapter.storageLocal).catch(() => null)
        : storageState.pendingDraft;

    this.state = {
      storageState,
      tabMeta,
      pendingDraft,
      mode: "page",
      title: "",
      url: "",
      resourceTypeSlug: "bookmark",
      description: "",
      notes: "",
      selectedCollectionIds: new Set<string>(),
      selectedTagIds: new Set<string>(),
      isFavorite: false,
      newTagName: "",
      newTagTone: "blue",
      creatingTag: false,
      duplicateResource: null,
      editingResource: null,
      editingExpectedVersion: null,
      conflictDetails: null,
      syncStatus: storageState.lastSyncedAt ? "synced" : "idle",
      isSubmitting: false,
      errorMessage: null,
      successInfo: null,
      setupServerUrl: storageState.serverUrl || DEFAULT_SERVER_URL,
      setupToken: "",
      showToken: false,
      isConnecting: false,
    };

    this.applyInitialCapturePrefill();
    this.render();

    if (this.isAuthenticated()) {
      void this.refreshWorkspaceAndDuplicates();
    }
  }

  private isAuthenticated(): boolean {
    return Boolean(this.state.storageState.apiToken && this.state.storageState.workspaceId);
  }

  private createClient(): ExtensionApiClient {
    const { serverUrl, apiToken } = this.state.storageState;
    if (!apiToken) {
      throw new Error("Extension is not connected.");
    }
    return new ExtensionApiClient({ serverUrl, apiToken });
  }

  private applyInitialCapturePrefill(): void {
    const { pendingDraft, tabMeta } = this.state;

    if (pendingDraft) {
      this.state.mode = pendingDraft.mode;
      this.state.title = pendingDraft.title;
      this.state.url = pendingDraft.url ?? "";
      this.state.description = pendingDraft.description ?? "";
      this.state.notes = pendingDraft.notes ?? "";
      this.state.resourceTypeSlug = pendingDraft.resourceTypeSlug;
      return;
    }

    if (tabMeta && tabMeta.selectedText.trim().length > 0) {
      const payload = buildSelectionNotePayload({
        selectedText: tabMeta.selectedText,
        pageTitle: tabMeta.title || null,
        pageUrl: tabMeta.isCapturable ? tabMeta.url : null,
      });
      this.state.mode = "selection";
      this.state.title = payload.title;
      this.state.url = payload.url ?? "";
      this.state.description = payload.description;
      this.state.notes = payload.notes;
      this.state.resourceTypeSlug = "note";
      return;
    }

    this.state.mode = "page";
    this.state.resourceTypeSlug = "bookmark";
    if (tabMeta) {
      this.state.title = tabMeta.title;
      this.state.url = tabMeta.isCapturable ? tabMeta.url : "";
      this.state.description = tabMeta.description;
      this.state.notes = "";
    }
  }

  private switchMode(nextMode: "page" | "selection"): void {
    if (this.state.mode === nextMode && !this.state.editingResource) {
      return;
    }
    this.state.editingResource = null;
    this.state.editingExpectedVersion = null;
    this.state.conflictDetails = null;
    this.state.errorMessage = null;
    this.state.successInfo = null;
    this.state.mode = nextMode;

    const { tabMeta } = this.state;
    if (nextMode === "selection") {
      this.state.resourceTypeSlug = "note";
      if (tabMeta && tabMeta.selectedText.trim().length > 0) {
        const payload = buildSelectionNotePayload({
          selectedText: tabMeta.selectedText,
          pageTitle: tabMeta.title || null,
          pageUrl: tabMeta.isCapturable ? tabMeta.url : null,
        });
        this.state.title = payload.title;
        this.state.url = payload.url ?? "";
        this.state.description = payload.description;
        this.state.notes = payload.notes;
      } else if (!this.state.title && tabMeta?.title) {
        this.state.title = `Note: ${tabMeta.title}`;
      }
    } else {
      this.state.resourceTypeSlug = "bookmark";
      if (tabMeta) {
        this.state.title = tabMeta.title;
        this.state.url = tabMeta.isCapturable ? tabMeta.url : "";
        this.state.description = tabMeta.description;
        this.state.notes = "";
      }
    }

    this.render();
  }

  private async refreshWorkspaceAndDuplicates(forceFull = false): Promise<void> {
    if (!this.isAuthenticated()) {
      return;
    }

    const wsId = this.state.storageState.workspaceId!;
    const client = this.createClient();

    this.state.syncStatus = "syncing";
    this.render();

    const [syncResult] = await Promise.all([
      syncExtensionWorkspace({
        client,
        storage: this.adapter.storageLocal,
        workspaceId: wsId,
        forceFull,
      }),
      this.checkDuplicateUrl(client, wsId),
    ]);

    this.state.storageState = await loadExtensionState(this.adapter.storageLocal);
    this.state.syncStatus = syncResult.status;

    if (syncResult.status === "unauthorized") {
      this.state.errorMessage =
        "Your extension token was rejected or revoked (401). Open Settings to reconnect.";
    } else if (syncResult.status === "offline") {
      this.state.errorMessage =
        "Server unreachable — showing cached collections and tags until back online.";
    } else if (syncResult.status === "error" && syncResult.errorMessage) {
      this.state.errorMessage = syncResult.errorMessage;
    }

    this.render();
  }

  private async checkDuplicateUrl(client: ExtensionApiClient, wsId: string): Promise<void> {
    const candidateUrl =
      this.state.url || (this.state.tabMeta?.isCapturable ? this.state.tabMeta.url : "");
    const domain = getDomainForDuplicateLookup(candidateUrl);
    if (!domain) {
      this.state.duplicateResource = null;
      return;
    }

    try {
      const activeResults = await client.searchResources(wsId, {
        domain,
        view: "all",
        limit: 100,
      });
      let match = findMatchingSavedResource(candidateUrl, activeResults.items);

      if (!match) {
        const archivedResults = await client.searchResources(wsId, {
          domain,
          view: "archive",
          limit: 50,
        });
        match = findMatchingSavedResource(candidateUrl, archivedResults.items);
      }

      this.state.duplicateResource = match;
    } catch {
      // Duplicate lookup is best-effort and must not block saving or offline usage.
    }
  }

  private enterEditMode(resource: ResourceDto): void {
    this.state.editingResource = resource;
    this.state.editingExpectedVersion = resource.version;
    this.state.conflictDetails = null;
    this.state.errorMessage = null;
    this.state.successInfo = null;
    this.state.title = resource.title;
    this.state.url = resource.url ?? "";
    this.state.resourceTypeSlug = resource.resourceType.slug || "bookmark";
    this.state.description = resource.description ?? "";
    this.state.notes = resource.content ?? "";
    this.state.selectedCollectionIds = new Set(resource.collections.map((c) => c.id));
    this.state.selectedTagIds = new Set(resource.tags.map((t) => t.id));
    this.state.isFavorite = resource.isFavorite;
    this.render();
  }

  private exitEditMode(): void {
    this.state.editingResource = null;
    this.state.editingExpectedVersion = null;
    this.state.conflictDetails = null;
    this.state.errorMessage = null;
    this.state.selectedCollectionIds = new Set<string>();
    this.state.selectedTagIds = new Set<string>();
    this.state.isFavorite = false;
    this.applyInitialCapturePrefill();
    this.render();
  }

  private async handleConnectSubmit(event: Event): Promise<void> {
    event.preventDefault();
    if (this.state.isConnecting) {
      return;
    }

    let validated: ReturnType<typeof validateExtensionConfig>;
    let originPattern: string;
    try {
      validated = validateExtensionConfig({
        serverUrl: this.state.setupServerUrl,
        apiToken: this.state.setupToken,
      });
      originPattern = normalizeServerOriginPattern(validated.serverUrl);
    } catch (error) {
      this.state.errorMessage = redactExtensionSecret(
        error instanceof Error ? error.message : "Invalid configuration.",
        this.state.setupToken,
      );
      this.render();
      return;
    }

    // Call permissions.request synchronously inside the user submit gesture before any await or DOM re-render.
    const permissionPromise = requestOriginPermissionSynchronously(this.adapter, originPattern);

    this.state.errorMessage = null;
    this.state.isConnecting = true;
    this.render();

    try {
      const granted = await permissionPromise;
      if (!granted) {
        this.state.errorMessage = `Host permission for ${originPattern} is required so the extension can communicate with your ResourceVault server.`;
        this.state.isConnecting = false;
        this.render();
        return;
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

      const savedState = await saveExtensionConfig(this.adapter.storageLocal, {
        serverUrl: validated.serverUrl,
        apiToken: validated.apiToken,
        workspaceId: targetWorkspace.id,
        workspaceName: targetWorkspace.name,
        userEmail: profile.email,
        tokenScopes: profile.tokenScopes,
      });

      const consumedDraft = await consumePendingDraft(this.adapter.storageLocal).catch(() => null);
      this.state.storageState = savedState;
      this.state.pendingDraft = consumedDraft;
      this.state.setupToken = "";
      this.state.isConnecting = false;

      this.applyInitialCapturePrefill();
      this.render();
      await this.refreshWorkspaceAndDuplicates(true);
    } catch (error) {
      this.state.errorMessage = redactExtensionSecret(
        error instanceof Error ? error.message : "Failed to connect to ResourceVault server.",
        this.state.setupToken,
      );
      this.state.isConnecting = false;
      this.render();
    }
  }

  private async handleOpenTokenGenerator(): Promise<void> {
    this.state.errorMessage = null;
    try {
      const normalized = validateExtensionServerUrl(this.state.setupServerUrl);
      await this.adapter.tabs.create({ url: `${normalized}/extension/connect`, active: true });
    } catch (error) {
      this.state.errorMessage =
        error instanceof Error ? error.message : "Enter a valid http:// or https:// server URL.";
      this.render();
    }
  }

  private async handleCreateInlineTag(): Promise<void> {
    if (this.state.creatingTag || !this.isAuthenticated()) {
      return;
    }

    const parsed = validateCreateTagInput({
      name: this.state.newTagName,
      color: this.state.newTagTone,
    });

    if (!parsed.ok) {
      this.state.errorMessage = parsed.message;
      this.render();
      return;
    }

    this.state.creatingTag = true;
    this.state.errorMessage = null;
    this.render();

    try {
      const wsId = this.state.storageState.workspaceId!;
      const client = this.createClient();
      const createdTag = await client.createTag(wsId, parsed.data);

      const mergedTags = [
        ...this.state.storageState.cachedTags.filter((tag) => tag.id !== createdTag.id),
        createdTag,
      ].sort((a, b) => a.name.localeCompare(b.name));

      this.state.storageState = await updateExtensionSyncCache(this.adapter.storageLocal, {
        lastSyncSeq: this.state.storageState.lastSyncSeq,
        lastSyncedAt: this.state.storageState.lastSyncedAt,
        cachedTags: mergedTags,
      });

      this.state.selectedTagIds.add(createdTag.id);
      this.state.newTagName = "";
    } catch (error) {
      if (error instanceof ExtensionApiError && error.isForbidden) {
        this.state.errorMessage =
          "Unable to create tag: your extension token does not include the 'tags:write' scope.";
      } else {
        this.state.errorMessage = redactExtensionSecret(
          error instanceof Error ? error.message : "Failed to create tag.",
          this.state.storageState.apiToken ?? undefined,
        );
      }
    } finally {
      this.state.creatingTag = false;
      this.render();
    }
  }

  private async handleSaveSubmit(event?: Event, overrideExpectedVersion?: number): Promise<void> {
    if (event) {
      event.preventDefault();
    }
    if (this.state.isSubmitting || !this.isAuthenticated()) {
      return;
    }

    const parsedTitle = validateResourceTitle(this.state.title);
    if (!parsedTitle.ok) {
      this.state.errorMessage = parsedTitle.message;
      this.render();
      return;
    }

    const trimmedUrl = this.state.url.trim();
    if (trimmedUrl.length > 0) {
      const parsedUrl = validateSafeHttpUrl(trimmedUrl);
      if (!parsedUrl.ok) {
        this.state.errorMessage = parsedUrl.message;
        this.render();
        return;
      }
    }

    this.state.isSubmitting = true;
    this.state.errorMessage = null;
    this.state.successInfo = null;
    this.render();

    const wsId = this.state.storageState.workspaceId!;
    const client = this.createClient();

    try {
      let saved: ResourceDto;
      const description = this.state.description.trim() || null;
      const notes = this.state.notes.trim() || null;
      const collectionIds = Array.from(this.state.selectedCollectionIds);
      const tagIds = Array.from(this.state.selectedTagIds);

      if (this.state.editingResource) {
        const expectedVersion =
          overrideExpectedVersion ??
          this.state.editingExpectedVersion ??
          this.state.editingResource.version;

        saved = await client.updateResource(wsId, this.state.editingResource.id, {
          expectedVersion,
          title: parsedTitle.data,
          url: trimmedUrl.length > 0 ? trimmedUrl : null,
          resourceTypeSlug: this.state.resourceTypeSlug,
          description,
          notes,
          collectionIds,
          tagIds,
          isFavorite: this.state.isFavorite,
        });

        this.state.editingResource = saved;
        this.state.editingExpectedVersion = saved.version;
        this.state.duplicateResource = saved;
        this.state.conflictDetails = null;
        this.state.successInfo = {
          message: `Updated "${saved.title}" (v${saved.version}).`,
          resourceId: saved.id,
        };
      } else {
        saved = await client.createResource(wsId, {
          title: parsedTitle.data,
          url: trimmedUrl.length > 0 ? trimmedUrl : null,
          resourceTypeSlug: this.state.resourceTypeSlug,
          description,
          notes,
          faviconUrl:
            this.state.mode === "page" && this.state.tabMeta?.faviconUrl
              ? this.state.tabMeta.faviconUrl
              : null,
          collectionIds,
          tagIds,
          isFavorite: this.state.isFavorite,
          metadata: {
            captureSource:
              this.state.mode === "selection"
                ? "extension_popup_selection"
                : "extension_popup_page",
          },
        });

        this.state.duplicateResource = saved;
        this.state.successInfo = {
          message: `Saved "${saved.title}" to your vault.`,
          resourceId: saved.id,
        };
      }

      // Trigger incremental sync after mutation so counts/cursor stay up to date.
      void syncExtensionWorkspace({
        client,
        storage: this.adapter.storageLocal,
        workspaceId: wsId,
      }).then(async (res) => {
        this.state.storageState = await loadExtensionState(this.adapter.storageLocal);
        this.state.syncStatus = res.status;
        this.render();
      });
    } catch (error) {
      if (error instanceof ExtensionApiError && error.isVersionConflict) {
        const conflict = error.getVersionConflictDetails<ResourceDto>();
        this.state.conflictDetails = conflict;
        this.state.errorMessage = conflict
          ? `Concurrent edit detected: server is at v${conflict.actualVersion} while your form was based on v${conflict.expectedVersion}.`
          : "This resource was updated in another session. Reload the latest version before retrying.";
      } else if (error instanceof ExtensionApiError && error.isForbidden) {
        this.state.errorMessage =
          "Permission denied (403): your token or workspace role does not allow writing resources.";
      } else if (error instanceof ExtensionApiError && error.isUnauthorized) {
        this.state.syncStatus = "unauthorized";
        this.state.errorMessage =
          "Authentication expired or token revoked (401). Open Settings to reconnect.";
      } else {
        this.state.errorMessage = redactExtensionSecret(
          error instanceof Error ? error.message : "Failed to save resource.",
          this.state.storageState.apiToken ?? undefined,
        );
      }
    } finally {
      this.state.isSubmitting = false;
      this.render();
    }
  }

  private async handleReloadConflictLatest(): Promise<void> {
    const conflict = this.state.conflictDetails;
    if (conflict?.currentEntity) {
      this.enterEditMode(conflict.currentEntity);
      return;
    }

    if (!this.state.editingResource || !this.isAuthenticated()) {
      return;
    }

    try {
      const client = this.createClient();
      const latest = await client.getResource(
        this.state.storageState.workspaceId!,
        this.state.editingResource.id,
      );
      this.enterEditMode(latest);
    } catch (error) {
      this.state.errorMessage = redactExtensionSecret(
        error instanceof Error ? error.message : "Failed to reload latest resource version.",
        this.state.storageState.apiToken ?? undefined,
      );
      this.render();
    }
  }

  private renderHeader(authenticated: boolean): HTMLElement {
    const header = createEl("header", { className: "popup-header" });

    const brandGroup = createEl("div", { className: "brand-group" });
    const orb = createEl("div", { className: "brand-orb" });
    orb.appendChild(createSvgIcon("vault", 13));
    brandGroup.appendChild(orb);

    const meta = createEl("div", { className: "brand-meta" });
    const titleRow = createEl("div", { className: "brand-title-row" });
    const nameEl = createEl("span", {
      className: "brand-name",
      text: authenticated
        ? (this.state.storageState.workspaceName ?? "ResourceVault")
        : "ResourceVault",
    });
    titleRow.appendChild(nameEl);

    if (authenticated) {
      const dot = createEl("span", {
        className: "sync-dot",
        attrs: {
          "data-status": this.state.syncStatus,
          title: `Sync status: ${this.state.syncStatus}`,
        },
      });
      titleRow.appendChild(dot);
    }
    meta.appendChild(titleRow);

    const subText = authenticated
      ? formatSyncTimestamp(this.state.storageState.lastSyncedAt)
      : "Self-Hostable Clipper";
    meta.appendChild(createEl("span", { className: "brand-sub", text: subText }));
    brandGroup.appendChild(meta);
    header.appendChild(brandGroup);

    const actions = createEl("div", { className: "header-actions" });

    if (authenticated) {
      const syncBtn = createEl("button", {
        className: "icon-btn",
        attrs: { type: "button", title: "Sync collections and tags" },
      });
      syncBtn.disabled = this.state.syncStatus === "syncing";
      syncBtn.appendChild(createSvgIcon("sync", 12));
      syncBtn.appendChild(
        createEl("span", { text: this.state.syncStatus === "syncing" ? "Syncing" : "Sync" }),
      );
      syncBtn.addEventListener("click", () => {
        void this.refreshWorkspaceAndDuplicates(false);
      });
      actions.appendChild(syncBtn);

      const openVaultBtn = createEl("button", {
        className: "icon-btn",
        attrs: { type: "button", title: "Open ResourceVault dashboard" },
      });
      openVaultBtn.appendChild(createSvgIcon("external", 12));
      openVaultBtn.appendChild(createEl("span", { text: "Vault" }));
      openVaultBtn.addEventListener("click", () => {
        void this.adapter.tabs.create({ url: this.state.storageState.serverUrl, active: true });
      });
      actions.appendChild(openVaultBtn);
    }

    const settingsBtn = createEl("button", {
      className: "icon-btn",
      attrs: { type: "button", title: "Extension Settings", "aria-label": "Settings" },
    });
    settingsBtn.appendChild(createSvgIcon("settings", 13));
    settingsBtn.addEventListener("click", () => {
      void this.adapter.runtime.openOptionsPage();
    });
    actions.appendChild(settingsBtn);

    header.appendChild(actions);
    return header;
  }

  private renderSetupView(): HTMLElement {
    const body = createEl("main", { className: "popup-body" });

    if (this.state.pendingDraft) {
      const draftBanner = createEl("div", { className: "banner banner-info" });
      draftBanner.appendChild(
        createEl("div", {
          className: "banner-title",
          text: "Captured item ready to save",
        }),
      );
      draftBanner.appendChild(
        createEl("div", {
          className: "banner-text",
          text: `"${this.state.pendingDraft.title}" will be prefilled as soon as you connect.`,
        }),
      );
      body.appendChild(draftBanner);
    }

    if (this.state.errorMessage) {
      const errBanner = createEl("div", { className: "banner banner-error" });
      errBanner.appendChild(
        createEl("div", { className: "banner-title", text: "Connection error" }),
      );
      errBanner.appendChild(
        createEl("div", { className: "banner-text", text: this.state.errorMessage }),
      );
      body.appendChild(errBanner);
    }

    const card = createEl("form", { className: "card" });
    card.addEventListener("submit", (event) => {
      void this.handleConnectSubmit(event);
    });

    card.appendChild(
      createEl("p", {
        className: "setup-intro",
        text: "Connect to any self-hosted or cloud ResourceVault server with a scoped Personal Access Token.",
      }),
    );

    // Server URL field
    const serverField = createEl("div", { className: "field" });
    const serverLabel = createEl("label", {
      className: "field-label",
      text: "Server URL",
      attrs: { for: "rv-setup-server" },
    });
    const serverInput = createEl("input", {
      className: "input",
      attrs: {
        id: "rv-setup-server",
        type: "url",
        placeholder: "http://localhost:3000",
        required: "true",
        autocomplete: "off",
        spellcheck: "false",
      },
    });
    serverInput.value = this.state.setupServerUrl;
    serverInput.addEventListener("input", () => {
      this.state.setupServerUrl = serverInput.value;
    });
    serverField.appendChild(serverLabel);
    serverField.appendChild(serverInput);
    card.appendChild(serverField);

    // One-click /extension/connect button
    const openConnectBtn = createEl("button", {
      className: "btn-secondary",
      attrs: { type: "button" },
    });
    openConnectBtn.appendChild(createSvgIcon("external", 12));
    openConnectBtn.appendChild(createEl("span", { text: "Open Server to Generate Token" }));
    openConnectBtn.addEventListener("click", () => {
      void this.handleOpenTokenGenerator();
    });
    card.appendChild(openConnectBtn);

    // Scoped Personal Access Token field (NEVER user password)
    const tokenField = createEl("div", { className: "field" });
    const tokenLabel = createEl("label", {
      className: "field-label",
      text: "Scoped Personal Access Token",
      attrs: { for: "rv-setup-token" },
    });
    tokenLabel.appendChild(createEl("span", { className: "field-hint", text: "rv_live_…" }));

    const tokenWrap = createEl("div", { className: "input-with-addon" });
    const tokenInput = createEl("input", {
      className: "input",
      attrs: {
        id: "rv-setup-token",
        type: this.state.showToken ? "text" : "password",
        placeholder: "rv_live_...",
        required: "true",
        autocomplete: "off",
        spellcheck: "false",
        "data-credential-kind": "personal-access-token",
      },
    });
    tokenInput.value = this.state.setupToken;
    tokenInput.addEventListener("input", () => {
      this.state.setupToken = tokenInput.value;
    });

    const toggleVisBtn = createEl("button", {
      className: "icon-btn",
      attrs: {
        type: "button",
        title: this.state.showToken ? "Hide token" : "Show token",
        "aria-label": this.state.showToken ? "Hide token" : "Show token",
      },
    });
    toggleVisBtn.appendChild(createSvgIcon(this.state.showToken ? "eye-off" : "eye", 13));
    toggleVisBtn.addEventListener("click", () => {
      this.state.showToken = !this.state.showToken;
      this.render();
    });

    tokenWrap.appendChild(tokenInput);
    tokenWrap.appendChild(toggleVisBtn);
    tokenField.appendChild(tokenLabel);
    tokenField.appendChild(tokenWrap);
    card.appendChild(tokenField);

    card.appendChild(
      createEl("p", {
        className: "security-note",
        text: "Security: User passwords are never collected or stored. Tokens are kept strictly in device-local browser storage (storage.local) and host access is requested only for your server origin.",
      }),
    );

    const connectBtn = createEl("button", {
      className: "btn-primary",
      text: this.state.isConnecting ? "Connecting…" : "Connect",
      attrs: { type: "submit" },
    });
    connectBtn.disabled = this.state.isConnecting;
    card.appendChild(connectBtn);

    body.appendChild(card);
    return body;
  }

  private renderAuthenticatedView(): HTMLElement {
    const body = createEl("main", { className: "popup-body" });

    // Mode toggle (hidden when actively editing an existing resource)
    if (!this.state.editingResource) {
      const modeToggle = createEl("div", { className: "mode-toggle" });

      const pageBtn = createEl("button", {
        className: `mode-btn${this.state.mode === "page" ? " active" : ""}`,
        text: "Save Page",
        attrs: { type: "button" },
      });
      pageBtn.addEventListener("click", () => this.switchMode("page"));

      const selectionBtn = createEl("button", {
        className: `mode-btn${this.state.mode === "selection" ? " active" : ""}`,
        text: "Save Selection / Note",
        attrs: { type: "button" },
      });
      selectionBtn.addEventListener("click", () => this.switchMode("selection"));

      modeToggle.appendChild(pageBtn);
      modeToggle.appendChild(selectionBtn);
      body.appendChild(modeToggle);
    }

    // Duplicate-URL banner (when not currently editing it)
    if (this.state.duplicateResource && !this.state.editingResource) {
      const dup = this.state.duplicateResource;
      const banner = createEl("div", { className: "banner banner-duplicate" });
      banner.appendChild(
        createEl("div", {
          className: "banner-title",
          text: dup.isArchived
            ? "Already saved in your vault (archived)"
            : "Already saved in your vault",
        }),
      );
      banner.appendChild(
        createEl("div", {
          className: "banner-text",
          text: `${dup.title} (v${dup.version})`,
        }),
      );
      const actions = createEl("div", { className: "banner-actions" });
      const editBtn = createEl("button", {
        className: "btn-secondary btn-compact",
        text: "Edit existing",
        attrs: { type: "button" },
      });
      editBtn.addEventListener("click", () => this.enterEditMode(dup));
      actions.appendChild(editBtn);

      const openBtn = createEl("button", {
        className: "btn-secondary btn-compact",
        text: "Open in Vault",
        attrs: { type: "button" },
      });
      openBtn.addEventListener("click", () => {
        void this.adapter.tabs.create({ url: this.state.storageState.serverUrl, active: true });
      });
      actions.appendChild(openBtn);

      banner.appendChild(actions);
      body.appendChild(banner);
    }

    // Active Edit Mode Banner
    if (this.state.editingResource) {
      const editing = this.state.editingResource;
      const editBanner = createEl("div", { className: "banner banner-info" });
      const row = createEl("div", { className: "banner-row" });
      row.appendChild(
        createEl("div", {
          className: "banner-title",
          text: `Editing existing resource (v${this.state.editingExpectedVersion ?? editing.version})`,
        }),
      );
      const cancelBtn = createEl("button", {
        className: "btn-secondary btn-compact",
        text: "Save as new",
        attrs: { type: "button" },
      });
      cancelBtn.addEventListener("click", () => this.exitEditMode());
      row.appendChild(cancelBtn);
      editBanner.appendChild(row);
      body.appendChild(editBanner);
    }

    // 409 VERSION_CONFLICT Recovery Banner
    if (this.state.conflictDetails) {
      const conflict = this.state.conflictDetails;
      const conflictBanner = createEl("div", { className: "banner banner-conflict" });
      conflictBanner.appendChild(
        createEl("div", { className: "banner-title", text: "Version conflict (409)" }),
      );
      conflictBanner.appendChild(
        createEl("div", {
          className: "banner-text",
          text: `Updated elsewhere (server v${conflict.actualVersion} vs your v${conflict.expectedVersion}). Choose how to resolve:`,
        }),
      );
      const actions = createEl("div", { className: "banner-actions" });

      const reloadBtn = createEl("button", {
        className: "btn-secondary btn-compact",
        text: "Reload latest",
        attrs: { type: "button" },
      });
      reloadBtn.addEventListener("click", () => {
        void this.handleReloadConflictLatest();
      });

      const overwriteBtn = createEl("button", {
        className: "btn-secondary btn-compact",
        text: "Overwrite with my edits",
        attrs: { type: "button" },
      });
      overwriteBtn.addEventListener("click", () => {
        void this.handleSaveSubmit(undefined, conflict.actualVersion);
      });

      actions.appendChild(reloadBtn);
      actions.appendChild(overwriteBtn);
      conflictBanner.appendChild(actions);
      body.appendChild(conflictBanner);
    }

    // Error Banner
    if (this.state.errorMessage && !this.state.conflictDetails) {
      const errBanner = createEl("div", { className: "banner banner-error" });
      errBanner.appendChild(
        createEl("div", { className: "banner-text", text: this.state.errorMessage }),
      );
      if (this.state.syncStatus === "unauthorized") {
        const actions = createEl("div", { className: "banner-actions" });
        const settingsBtn = createEl("button", {
          className: "btn-secondary btn-compact",
          text: "Open Settings",
          attrs: { type: "button" },
        });
        settingsBtn.addEventListener("click", () => {
          void this.adapter.runtime.openOptionsPage();
        });
        actions.appendChild(settingsBtn);
        errBanner.appendChild(actions);
      }
      body.appendChild(errBanner);
    }

    // Success Banner
    if (this.state.successInfo) {
      const okBanner = createEl("div", { className: "banner banner-success" });
      const row = createEl("div", { className: "banner-row" });
      row.appendChild(
        createEl("div", { className: "banner-title", text: this.state.successInfo.message }),
      );
      const openLinkBtn = createEl("button", {
        className: "btn-secondary btn-compact",
        text: "Open in ResourceVault",
        attrs: { type: "button" },
      });
      openLinkBtn.addEventListener("click", () => {
        void this.adapter.tabs.create({ url: this.state.storageState.serverUrl, active: true });
      });
      row.appendChild(openLinkBtn);
      okBanner.appendChild(row);
      body.appendChild(okBanner);
    }

    // Main Resource Form Card
    const form = createEl("form", { className: "card" });
    form.addEventListener("submit", (event) => {
      void this.handleSaveSubmit(event);
    });

    // Title
    const titleField = createEl("div", { className: "field" });
    titleField.appendChild(
      createEl("label", { className: "field-label", text: "Title", attrs: { for: "rv-title" } }),
    );
    const titleInput = createEl("input", {
      className: "input",
      attrs: {
        id: "rv-title",
        type: "text",
        placeholder: "Resource title",
        maxlength: "300",
        required: "true",
      },
    });
    titleInput.value = this.state.title;
    titleInput.addEventListener("input", () => {
      this.state.title = titleInput.value;
    });
    titleField.appendChild(titleInput);
    form.appendChild(titleField);

    // URL + Resource Type row
    const urlField = createEl("div", { className: "field" });
    const urlLabel = createEl("label", {
      className: "field-label",
      text: "URL",
      attrs: { for: "rv-url" },
    });
    urlLabel.appendChild(
      createEl("span", {
        className: "field-hint",
        text:
          this.state.mode === "selection" || this.state.resourceTypeSlug === "note"
            ? "Optional for notes"
            : this.state.tabMeta && !this.state.tabMeta.isCapturable
              ? "Browser internal page"
              : "http:// or https://",
      }),
    );
    const urlInput = createEl("input", {
      className: "input",
      attrs: {
        id: "rv-url",
        type: "url",
        placeholder: "https://example.com",
        spellcheck: "false",
      },
    });
    urlInput.value = this.state.url;
    urlInput.addEventListener("input", () => {
      this.state.url = urlInput.value;
    });
    urlField.appendChild(urlLabel);
    urlField.appendChild(urlInput);
    form.appendChild(urlField);

    const typeField = createEl("div", { className: "field" });
    typeField.appendChild(
      createEl("label", {
        className: "field-label",
        text: "Resource Type",
        attrs: { for: "rv-type" },
      }),
    );
    const typeSelect = createEl("select", {
      className: "select",
      attrs: { id: "rv-type" },
    });
    let matchedOption = false;
    for (const option of EXTENSION_RESOURCE_TYPE_OPTIONS) {
      const optEl = createEl("option", {
        text: option.label,
        attrs: { value: option.slug },
      });
      if (option.slug === this.state.resourceTypeSlug) {
        optEl.selected = true;
        matchedOption = true;
      }
      typeSelect.appendChild(optEl);
    }
    if (!matchedOption && this.state.resourceTypeSlug.trim().length > 0) {
      const customLabel =
        this.state.editingResource?.resourceType.slug === this.state.resourceTypeSlug
          ? this.state.editingResource.resourceType.label
          : this.state.resourceTypeSlug;
      const customOpt = createEl("option", {
        text: customLabel,
        attrs: { value: this.state.resourceTypeSlug },
      });
      customOpt.selected = true;
      typeSelect.appendChild(customOpt);
    }
    typeSelect.addEventListener("change", () => {
      this.state.resourceTypeSlug = typeSelect.value;
    });
    typeField.appendChild(typeSelect);
    form.appendChild(typeField);

    // Description
    const descField = createEl("div", { className: "field" });
    descField.appendChild(
      createEl("label", {
        className: "field-label",
        text: "Description",
        attrs: { for: "rv-description" },
      }),
    );
    const descArea = createEl("textarea", {
      className: "textarea",
      attrs: {
        id: "rv-description",
        rows: "2",
        placeholder: "Short summary or context…",
      },
    });
    descArea.value = this.state.description;
    descArea.addEventListener("input", () => {
      this.state.description = descArea.value;
    });
    descField.appendChild(descArea);
    form.appendChild(descField);

    // Notes / Selected Text
    const notesField = createEl("div", { className: "field" });
    notesField.appendChild(
      createEl("label", {
        className: "field-label",
        text: "Notes / Selected Text",
        attrs: { for: "rv-notes" },
      }),
    );
    const notesArea = createEl("textarea", {
      className: "textarea",
      attrs: {
        id: "rv-notes",
        rows: this.state.mode === "selection" ? "4" : "2",
        placeholder: "Markdown notes or highlighted excerpt…",
      },
    });
    notesArea.value = this.state.notes;
    notesArea.addEventListener("input", () => {
      this.state.notes = notesArea.value;
    });
    notesField.appendChild(notesArea);
    form.appendChild(notesField);

    // Collections multi-select chips
    form.appendChild(this.renderCollectionsField(this.state.storageState.cachedCollections));

    // Tags multi-select pills + inline + Add tag
    form.appendChild(this.renderTagsField(this.state.storageState.cachedTags));

    // Footer: Favorite Heart + Primary Save CTA
    const footer = createEl("div", { className: "action-footer" });

    const favBtn = createEl("button", {
      className: `favorite-btn${this.state.isFavorite ? " active" : ""}`,
      attrs: {
        type: "button",
        "aria-pressed": this.state.isFavorite ? "true" : "false",
      },
    });
    favBtn.appendChild(createSvgIcon(this.state.isFavorite ? "heart-filled" : "heart", 14));
    favBtn.appendChild(createEl("span", { text: "Favorite" }));
    favBtn.addEventListener("click", () => {
      this.state.isFavorite = !this.state.isFavorite;
      this.render();
    });

    const submitLabel = this.state.isSubmitting
      ? this.state.editingResource
        ? "Updating…"
        : "Saving…"
      : this.state.editingResource
        ? "Update Resource"
        : "Save to Vault";

    const submitBtn = createEl("button", {
      className: "btn-primary",
      text: submitLabel,
      attrs: { type: "submit" },
    });
    submitBtn.disabled = this.state.isSubmitting;

    footer.appendChild(favBtn);
    footer.appendChild(submitBtn);
    form.appendChild(footer);

    body.appendChild(form);
    return body;
  }

  private renderCollectionsField(collections: readonly CollectionDto[]): HTMLElement {
    const field = createEl("div", { className: "field" });
    const label = createEl("div", { className: "field-label", text: "Collections" });
    label.appendChild(
      createEl("span", {
        className: "field-hint",
        text: `${this.state.selectedCollectionIds.size} selected`,
      }),
    );
    field.appendChild(label);

    const list = createEl("div", { className: "chip-list" });
    if (collections.length === 0) {
      list.appendChild(
        createEl("span", {
          className: "empty-chip-hint",
          text: "No synced collections available.",
        }),
      );
    } else {
      for (const col of collections) {
        const selected = this.state.selectedCollectionIds.has(col.id);
        const chip = createEl("button", {
          className: `collection-chip${selected ? " selected" : ""}`,
          text: col.name,
          attrs: {
            type: "button",
            "aria-pressed": selected ? "true" : "false",
          },
        });
        chip.addEventListener("click", () => {
          if (this.state.selectedCollectionIds.has(col.id)) {
            this.state.selectedCollectionIds.delete(col.id);
          } else {
            this.state.selectedCollectionIds.add(col.id);
          }
          this.render();
        });
        list.appendChild(chip);
      }
    }

    field.appendChild(list);
    return field;
  }

  private renderTagsField(tags: readonly TagDto[]): HTMLElement {
    const field = createEl("div", { className: "field" });
    const label = createEl("div", { className: "field-label", text: "Tags" });
    label.appendChild(
      createEl("span", {
        className: "field-hint",
        text: `${this.state.selectedTagIds.size} selected`,
      }),
    );
    field.appendChild(label);

    const list = createEl("div", { className: "chip-list" });
    if (tags.length === 0) {
      list.appendChild(
        createEl("span", {
          className: "empty-chip-hint",
          text: "No synced tags yet — create one below.",
        }),
      );
    } else {
      for (const tag of tags) {
        const selected = this.state.selectedTagIds.has(tag.id);
        const tone = normalizeTagTone(tag.color);
        const pill = createEl("button", {
          className: `tag-pill${selected ? " selected" : ""}`,
          text: tag.name,
          attrs: {
            type: "button",
            "data-tone": tone,
            "aria-pressed": selected ? "true" : "false",
          },
        });
        pill.addEventListener("click", () => {
          if (this.state.selectedTagIds.has(tag.id)) {
            this.state.selectedTagIds.delete(tag.id);
          } else {
            this.state.selectedTagIds.add(tag.id);
          }
          this.render();
        });
        list.appendChild(pill);
      }
    }
    field.appendChild(list);

    // Inline + Add tag row
    const addRow = createEl("div", { className: "inline-tag-row" });
    const tagInput = createEl("input", {
      className: "input",
      attrs: {
        id: "rv-new-tag-name",
        type: "text",
        placeholder: "Add new tag…",
        maxlength: "60",
        "aria-label": "New tag name",
      },
    });
    tagInput.value = this.state.newTagName;
    tagInput.addEventListener("input", () => {
      this.state.newTagName = tagInput.value;
    });
    tagInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        void this.handleCreateInlineTag();
      }
    });

    const toneSelect = createEl("select", {
      className: "select",
      attrs: { id: "rv-new-tag-tone", "aria-label": "New tag tone" },
    });
    for (const tone of TAG_TONES) {
      const opt = createEl("option", {
        text: tone.charAt(0).toUpperCase() + tone.slice(1),
        attrs: { value: tone },
      });
      if (tone === this.state.newTagTone) {
        opt.selected = true;
      }
      toneSelect.appendChild(opt);
    }
    toneSelect.addEventListener("change", () => {
      this.state.newTagTone = toneSelect.value as TagTone;
    });

    const addBtn = createEl("button", {
      className: "btn-secondary btn-compact",
      attrs: { type: "button" },
    });
    addBtn.disabled = this.state.creatingTag;
    addBtn.appendChild(createSvgIcon("plus", 11));
    addBtn.appendChild(createEl("span", { text: this.state.creatingTag ? "Adding" : "Add tag" }));
    addBtn.addEventListener("click", () => {
      void this.handleCreateInlineTag();
    });

    addRow.appendChild(tagInput);
    addRow.appendChild(toneSelect);
    addRow.appendChild(addBtn);
    field.appendChild(addRow);

    return field;
  }

  private render(): void {
    preserveFocusAroundRender(this.root, () => {
      clearChildren(this.root);
      const authenticated = this.isAuthenticated();
      this.root.appendChild(this.renderHeader(authenticated));
      this.root.appendChild(
        authenticated ? this.renderAuthenticatedView() : this.renderSetupView(),
      );
    });
  }
}

function bootstrapPopup(): void {
  const root = document.getElementById("app");
  if (!root) {
    return;
  }
  const adapter = resolveBrowserAdapter();
  const controller = new PopupController(root, adapter);
  void controller.init();
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bootstrapPopup, { once: true });
  } else {
    bootstrapPopup();
  }
}
