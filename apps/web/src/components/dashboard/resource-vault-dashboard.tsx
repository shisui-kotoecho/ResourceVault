"use client";

import type {
  BuiltInResourceTypeSlug,
  CollectionDto,
  ImportExecuteResultDto,
  ResourceDto,
  ResourceListQueryDto,
  ResourceTypeDto,
  TagDto,
  TagTone,
  WorkspaceDto,
  WorkspaceStatsDto,
} from "@rv/types";
import { Badge, Button, Dialog, DialogTitle, SheetContent, cn } from "@rv/ui";
import {
  CheckSquare,
  Loader2,
  MinusSquare,
  RefreshCw,
  Square,
  Trash2,
  WifiOff,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/i18n";
import {
  RESOURCE_TYPE_LABELS,
  SEED_COLLECTIONS,
  SEED_RESOURCES,
  SEED_TAGS,
  SEED_WORKSPACES,
} from "../../data/seed-resources";
import {
  apiClient,
  getErrorMessage,
  isNetworkError,
  isUnauthorizedError,
} from "../../lib/api-client";
import { BulkActionToolbar } from "./bulk-action-toolbar";
import { DashboardSidebar } from "./dashboard-sidebar";
import {
  DashboardEmptyState,
  DashboardErrorState,
  DashboardLoadingSkeleton,
  ToastViewport,
  type ToastNotice,
} from "./dashboard-states";
import { DashboardToolbar, type UiStateMode } from "./dashboard-toolbar";
import {
  buildResourceTypeOptions,
  mapCollectionDtoToView,
  mapResourceDtoToView,
  mapSeedCollectionToView,
  mapSeedResourceToView,
  mapSeedTagToView,
  mapSeedWorkspaceToView,
  mapTagDtoToView,
  mapWorkspaceDtoToView,
  type AuthenticatedUserInfo,
  type DashboardSortOption,
  type DashboardViewCollection,
  type DashboardViewResource,
  type DashboardViewTag,
  type DashboardViewWorkspace,
  type ViewMode,
  type ViewScope,
} from "./dashboard-types";
import { ImportExportDialog } from "./import-export-dialog";
import { ResourceCard } from "./resource-card";
import {
  BulkDeleteConfirmDialog,
  CollectionFormDialog,
  CreateWorkspaceDialog,
  ResourceDetailDrawer,
  ResourceFormDialog,
  TagFormDialog,
  type CollectionFormValues,
  type ResourceFormValues,
} from "./resource-dialogs";
import { ResourceListRow } from "./resource-list-row";
import {
  areAllDisplayedSelected,
  areSomeDisplayedSelected,
  clearResourceSelection,
  EMPTY_RESOURCE_SELECTION,
  getSelectedResourceCount,
  isResourceSelected,
  pruneSelectionIds,
  selectAllMatchingResources,
  toggleResourceSelection,
  toggleSelectAllDisplayed,
  type ResourceSelectionState,
} from "./resource-selection";
import { StatsCards } from "./stats-cards";
import { useWorkspaceSync } from "./use-workspace-sync";

export interface ResourceVaultDashboardProps {
  readonly mode?: "live" | "demo";
  readonly initialUiState?: UiStateMode;
  readonly currentUser?: AuthenticatedUserInfo;
  readonly initialWorkspaces?: readonly WorkspaceDto[];
  readonly initialSyncAnchor?: {
    readonly workspaceId: string;
    readonly latestSeq: number;
  };
}

const PAGE_LIMIT = 48;

function extractDomain(url?: string | null): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return undefined;
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function pickInitialWorkspaceId(workspaces: readonly WorkspaceDto[]): string {
  const personal = workspaces.find((ws) => ws.type === "personal");
  return personal?.id ?? workspaces[0]?.id ?? "";
}

export function ResourceVaultDashboard({
  mode = "demo",
  initialUiState = "ready",
  currentUser,
  initialWorkspaces = [],
  initialSyncAnchor,
}: ResourceVaultDashboardProps) {
  const { t } = useI18n();
  const isLiveMode = mode === "live";

  const [hostLabel, setHostLabel] = useState("resourcevault.local");

  // ── Workspace list & active workspace ──────────────────────────────────
  const [liveWorkspaces, setLiveWorkspaces] = useState<WorkspaceDto[]>(() => [
    ...initialWorkspaces,
  ]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string>(() =>
    isLiveMode ? pickInitialWorkspaceId(initialWorkspaces) : SEED_WORKSPACES[0]!.id,
  );

  // ── Demo mode local state ──────────────────────────────────────────────
  const [demoResources, setDemoResources] = useState<DashboardViewResource[]>(() =>
    SEED_RESOURCES.map(mapSeedResourceToView),
  );
  const [demoCollections, setDemoCollections] = useState<DashboardViewCollection[]>(() =>
    SEED_COLLECTIONS.map(mapSeedCollectionToView),
  );
  const [demoTags, setDemoTags] = useState<DashboardViewTag[]>(() =>
    SEED_TAGS.map(mapSeedTagToView),
  );
  const [demoWorkspaces, setDemoWorkspaces] = useState<DashboardViewWorkspace[]>(() =>
    SEED_WORKSPACES.map(mapSeedWorkspaceToView),
  );

  // ── Live API state ─────────────────────────────────────────────────────
  const [liveResources, setLiveResources] = useState<ResourceDto[]>([]);
  const [liveTotalCount, setLiveTotalCount] = useState<number>(0);
  const [liveNextCursor, setLiveNextCursor] = useState<string | null>(null);
  const [liveStats, setLiveStats] = useState<WorkspaceStatsDto | null>(null);
  const [liveCollections, setLiveCollections] = useState<CollectionDto[]>([]);
  const [liveTags, setLiveTags] = useState<TagDto[]>([]);
  const [liveResourceTypes, setLiveResourceTypes] = useState<ResourceTypeDto[]>([]);

  const [isWorkspaceLoading, setIsWorkspaceLoading] = useState<boolean>(isLiveMode);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [isLoadingMore, setIsLoadingMore] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [detailFreshResource, setDetailFreshResource] = useState<DashboardViewResource | null>(
    null,
  );

  // ── Filters, Search, Sort & Layout ─────────────────────────────────────
  const [viewScope, setViewScope] = useState<ViewScope>("all");
  const [selectedCollectionId, setSelectedCollectionId] = useState<string | null>(null);
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [selectedTypes, setSelectedTypes] = useState<BuiltInResourceTypeSlug[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState("");
  const [viewMode, setViewMode] = useState<ViewMode>("grid");
  const [sortBy, setSortBy] = useState<DashboardSortOption>("date_desc");

  // ── Shell, Dialogs & Feedback ──────────────────────────────────────────
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);

  const [uiStateMode, setUiStateMode] = useState<UiStateMode>(initialUiState);
  const [toasts, setToasts] = useState<ToastNotice[]>([]);

  const [resourceDialogOpen, setResourceDialogOpen] = useState(false);
  const [editingResource, setEditingResource] = useState<DashboardViewResource | null>(null);
  const [collectionDialogOpen, setCollectionDialogOpen] = useState(false);
  const [editingCollection, setEditingCollection] = useState<DashboardViewCollection | null>(null);
  const [tagDialogOpen, setTagDialogOpen] = useState(false);
  const [workspaceDialogOpen, setWorkspaceDialogOpen] = useState(false);
  const [importExportOpen, setImportExportOpen] = useState(false);
  const [importExportInitialTab, setImportExportInitialTab] = useState<"import" | "export">(
    "import",
  );
  const [detailResourceId, setDetailResourceId] = useState<string | null>(null);
  const [selection, setSelection] = useState<ResourceSelectionState>(EMPTY_RESOURCE_SELECTION);
  const [bulkDeleteDialogOpen, setBulkDeleteDialogOpen] = useState(false);
  const [isBulkDeleting, setIsBulkDeleting] = useState(false);

  const sidebarSearchRef = useRef<HTMLInputElement | null>(null);
  const searchAbortRef = useRef<AbortController | null>(null);
  const hasLoadedWorkspaceRef = useRef<string | null>(null);

  useEffect(() => {
    if (typeof window !== "undefined" && window.location.host) {
      setHostLabel(window.location.host);
    }
  }, []);

  // Debounce search query for live PostgreSQL Full-Text Search
  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (trimmed.length === 0) {
      setDebouncedSearchQuery("");
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedSearchQuery(trimmed);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  const handleUnauthorized = useCallback(() => {
    if (typeof window !== "undefined") {
      window.location.assign("/sign-in");
    }
  }, []);

  const pushToast = useCallback(
    (
      message: string,
      options?: {
        readonly variant?: "success" | "error";
        readonly label?: string;
        readonly onUndo?: () => void;
      },
    ) => {
      const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [
        ...prev.slice(-2),
        {
          id,
          message,
          variant: options?.variant ?? "success",
          undoLabel: options?.label,
          onUndo: options?.onUndo,
        },
      ]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((item) => item.id !== id));
      }, 4500);
    },
    [],
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  // Global keyboard shortcut: Cmd/Ctrl + K focuses search
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (window.innerWidth >= 1024) {
          setDesktopSidebarOpen(true);
          sidebarSearchRef.current?.focus();
        } else {
          setMobileDrawerOpen(true);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Ensure live workspaces are loaded if server component passed none
  useEffect(() => {
    if (!isLiveMode || liveWorkspaces.length > 0) return;
    let cancelled = false;
    setIsWorkspaceLoading(true);
    apiClient
      .listWorkspaces()
      .then((list) => {
        if (cancelled) return;
        setLiveWorkspaces(list);
        if (list.length > 0) {
          setActiveWorkspaceId(pickInitialWorkspaceId(list));
        } else {
          setIsWorkspaceLoading(false);
        }
      })
      .catch((error) => {
        if (cancelled) return;
        if (isUnauthorizedError(error)) {
          handleUnauthorized();
          return;
        }
        setLoadError(getErrorMessage(error, "Unable to load your workspaces."));
        setIsWorkspaceLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isLiveMode, liveWorkspaces.length, handleUnauthorized]);

  // ── Live API loaders ───────────────────────────────────────────────────
  const buildCurrentQuery = useCallback(
    (cursor?: string): ResourceListQueryDto => ({
      q: debouncedSearchQuery || undefined,
      view: viewScope,
      collectionId: viewScope === "all" && selectedCollectionId ? selectedCollectionId : undefined,
      tagIds: selectedTagIds.length > 0 ? selectedTagIds : undefined,
      resourceTypes: selectedTypes.length > 0 ? selectedTypes : undefined,
      sort: sortBy,
      cursor,
      limit: PAGE_LIMIT,
    }),
    [debouncedSearchQuery, viewScope, selectedCollectionId, selectedTagIds, selectedTypes, sortBy],
  );

  const loadWorkspaceMetadata = useCallback(async (wsId: string) => {
    const [stats, cols, tags, types] = await Promise.all([
      apiClient.getWorkspaceStats(wsId),
      apiClient.listCollections(wsId),
      apiClient.listTags(wsId),
      apiClient.listResourceTypes(wsId),
    ]);
    setLiveStats(stats);
    setLiveCollections(cols);
    setLiveTags(tags);
    setLiveResourceTypes(types);
  }, []);

  const loadWorkspaceResources = useCallback(
    async (wsId: string, query: ResourceListQueryDto, options: { append?: boolean } = {}) => {
      if (!options.append) {
        searchAbortRef.current?.abort();
        const controller = new AbortController();
        searchAbortRef.current = controller;

        const result = await apiClient.listResources(wsId, query, controller.signal);
        setLiveResources([...result.items]);
        setLiveTotalCount(result.totalCount);
        setLiveNextCursor(result.nextCursor);
      } else {
        const result = await apiClient.listResources(wsId, query);
        setLiveResources((prev) => {
          const seen = new Set(prev.map((item) => item.id));
          const merged = [...prev];
          for (const item of result.items) {
            if (!seen.has(item.id)) {
              merged.push(item);
            }
          }
          return merged;
        });
        setLiveTotalCount(result.totalCount);
        setLiveNextCursor(result.nextCursor);
      }
    },
    [],
  );

  const refreshLiveWorkspace = useCallback(
    async (options: { showSkeleton?: boolean; toastOnSuccess?: string } = {}) => {
      if (!isLiveMode || !activeWorkspaceId) return;
      if (options.showSkeleton) {
        setIsWorkspaceLoading(true);
      } else {
        setIsRefreshing(true);
      }
      setLoadError(null);

      try {
        await Promise.all([
          loadWorkspaceMetadata(activeWorkspaceId),
          loadWorkspaceResources(activeWorkspaceId, buildCurrentQuery()),
        ]);
        hasLoadedWorkspaceRef.current = activeWorkspaceId;
        if (options.toastOnSuccess) {
          pushToast(options.toastOnSuccess);
        }
      } catch (error) {
        if (isAbortError(error)) return;
        if (isUnauthorizedError(error)) {
          handleUnauthorized();
          return;
        }
        const alreadyLoaded = hasLoadedWorkspaceRef.current === activeWorkspaceId;
        const offlineNow =
          (typeof navigator !== "undefined" && navigator.onLine === false) || isNetworkError(error);
        if (alreadyLoaded && offlineNow) {
          // Keep already-loaded cards visible while offline instead of replacing the workspace with a full-screen error
          pushToast(t("toast.stillOffline"), { variant: "error" });
        } else {
          setLoadError(getErrorMessage(error, "Could not load workspace data."));
        }
      } finally {
        setIsWorkspaceLoading(false);
        setIsRefreshing(false);
      }
    },
    [
      isLiveMode,
      activeWorkspaceId,
      loadWorkspaceMetadata,
      loadWorkspaceResources,
      buildCurrentQuery,
      pushToast,
      handleUnauthorized,
    ],
  );

  // Live server-authoritative multi-device delta sync (polls gently while visible + online/focus catch-up)
  const initialSyncSeq =
    initialSyncAnchor && initialSyncAnchor.workspaceId === activeWorkspaceId
      ? initialSyncAnchor.latestSeq
      : null;

  const sync = useWorkspaceSync({
    enabled: isLiveMode && Boolean(activeWorkspaceId),
    workspaceId: activeWorkspaceId,
    initialSeq: initialSyncSeq,
    onUnauthorized: handleUnauthorized,
    onRemoteChanges: async (delta) => {
      if (!activeWorkspaceId) return;
      await Promise.all([
        loadWorkspaceMetadata(activeWorkspaceId),
        loadWorkspaceResources(activeWorkspaceId, buildCurrentQuery()),
      ]);
      if (detailResourceId) {
        const updatedDetail = delta.entities.resources.find((r) => r.id === detailResourceId);
        if (updatedDetail) {
          setDetailFreshResource(mapResourceDtoToView(updatedDetail));
        } else if (
          delta.changes.some(
            (c) =>
              c.entityType === "resource" &&
              c.entityId === detailResourceId &&
              c.operation === "delete",
          )
        ) {
          setDetailResourceId(null);
          setDetailFreshResource(null);
        }
      }
    },
  });

  const { markConflict, clearConflict } = sync;
  const handleConflictChange = useCallback(
    (hasConflict: boolean) => {
      if (hasConflict) {
        markConflict();
      } else {
        clearConflict();
      }
    },
    [markConflict, clearConflict],
  );

  // Load metadata when active workspace changes in live mode
  useEffect(() => {
    if (!isLiveMode || !activeWorkspaceId) return;
    let cancelled = false;

    const isFirstForWorkspace = hasLoadedWorkspaceRef.current !== activeWorkspaceId;
    if (isFirstForWorkspace) {
      setIsWorkspaceLoading(true);
    }
    setLoadError(null);

    loadWorkspaceMetadata(activeWorkspaceId).catch((error) => {
      if (cancelled || isAbortError(error)) return;
      if (isUnauthorizedError(error)) {
        handleUnauthorized();
        return;
      }
      setLoadError(getErrorMessage(error, "Unable to load workspace summary."));
      setIsWorkspaceLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [isLiveMode, activeWorkspaceId, loadWorkspaceMetadata, handleUnauthorized]);

  // Load resources whenever workspace, query, view, filters, or sort change in live mode
  useEffect(() => {
    if (!isLiveMode || !activeWorkspaceId) return;
    let cancelled = false;

    const isFirstForWorkspace = hasLoadedWorkspaceRef.current !== activeWorkspaceId;
    if (isFirstForWorkspace) {
      setIsWorkspaceLoading(true);
    } else {
      setIsRefreshing(true);
    }
    setLoadError(null);

    loadWorkspaceResources(activeWorkspaceId, buildCurrentQuery())
      .then(() => {
        if (cancelled) return;
        hasLoadedWorkspaceRef.current = activeWorkspaceId;
      })
      .catch((error) => {
        if (cancelled || isAbortError(error)) return;
        if (isUnauthorizedError(error)) {
          handleUnauthorized();
          return;
        }
        setLoadError(getErrorMessage(error, "Unable to load workspace resources."));
      })
      .finally(() => {
        if (!cancelled) {
          setIsWorkspaceLoading(false);
          setIsRefreshing(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    isLiveMode,
    activeWorkspaceId,
    buildCurrentQuery,
    loadWorkspaceResources,
    handleUnauthorized,
  ]);

  // Refresh selected detail resource from API when drawer opens in live mode
  useEffect(() => {
    if (!isLiveMode || !activeWorkspaceId || !detailResourceId) {
      setDetailFreshResource(null);
      return;
    }
    let cancelled = false;
    apiClient
      .getResource(activeWorkspaceId, detailResourceId)
      .then((dto) => {
        if (!cancelled) {
          setDetailFreshResource(mapResourceDtoToView(dto));
        }
      })
      .catch(() => {
        // Keep existing cached copy if background detail refresh fails.
      });

    return () => {
      cancelled = true;
    };
  }, [isLiveMode, activeWorkspaceId, detailResourceId]);

  // ── Unified View Models (Live vs Demo) ─────────────────────────────────
  const workspaces: readonly DashboardViewWorkspace[] = useMemo(() => {
    if (isLiveMode) {
      return liveWorkspaces.map((ws) => mapWorkspaceDtoToView(ws, hostLabel));
    }
    return demoWorkspaces;
  }, [isLiveMode, liveWorkspaces, hostLabel, demoWorkspaces]);

  const activeWorkspace: DashboardViewWorkspace = useMemo(() => {
    const found = workspaces.find((ws) => ws.id === activeWorkspaceId) ?? workspaces[0];
    if (found) return found;
    return {
      id: activeWorkspaceId || "workspace",
      name: "ResourceVault",
      slug: "workspace",
      type: "personal",
      role: "owner",
      hostLabel,
    };
  }, [workspaces, activeWorkspaceId, hostLabel]);

  const canWrite = activeWorkspace.role !== "viewer";

  const collections: readonly DashboardViewCollection[] = useMemo(() => {
    if (isLiveMode) {
      return liveCollections.map(mapCollectionDtoToView);
    }
    return demoCollections;
  }, [isLiveMode, liveCollections, demoCollections]);

  const tags: readonly DashboardViewTag[] = useMemo(() => {
    if (isLiveMode) {
      return liveTags.map(mapTagDtoToView);
    }
    return demoTags;
  }, [isLiveMode, liveTags, demoTags]);

  const tagMap = useMemo(() => new Map(tags.map((tag) => [tag.id, tag])), [tags]);

  const resourceTypeOptions = useMemo(
    () => buildResourceTypeOptions(isLiveMode ? liveResourceTypes : []),
    [isLiveMode, liveResourceTypes],
  );

  // ── Demo mode client-side computations ─────────────────────────────────
  const demoWorkspaceResources = useMemo(
    () => demoResources.filter((res) => res.workspaceId === activeWorkspace.id),
    [demoResources, activeWorkspace.id],
  );
  const demoActiveNonTrashed = useMemo(
    () => demoWorkspaceResources.filter((res) => !res.isTrashed && !res.isArchived),
    [demoWorkspaceResources],
  );
  const demoFavorites = useMemo(
    () => demoWorkspaceResources.filter((res) => res.isFavorite && !res.isTrashed),
    [demoWorkspaceResources],
  );
  const demoArchived = useMemo(
    () => demoWorkspaceResources.filter((res) => res.isArchived && !res.isTrashed),
    [demoWorkspaceResources],
  );
  const demoTrashed = useMemo(
    () => demoWorkspaceResources.filter((res) => res.isTrashed),
    [demoWorkspaceResources],
  );

  const demoCollectionCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const res of demoActiveNonTrashed) {
      for (const colId of res.collectionIds) {
        counts.set(colId, (counts.get(colId) ?? 0) + 1);
      }
    }
    return counts;
  }, [demoActiveNonTrashed]);

  const demoUsedTagsCount = useMemo(() => {
    const used = new Set<string>();
    for (const res of demoActiveNonTrashed) {
      for (const tagId of res.tagIds) {
        used.add(tagId);
      }
    }
    return used.size;
  }, [demoActiveNonTrashed]);

  const demoFilteredResources = useMemo(() => {
    if (isLiveMode) return [];
    let base: DashboardViewResource[];
    if (viewScope === "favorites") {
      base = demoFavorites;
    } else if (viewScope === "archive") {
      base = demoArchived;
    } else if (viewScope === "trash") {
      base = demoTrashed;
    } else {
      base = demoActiveNonTrashed;
    }

    if (viewScope === "all" && selectedCollectionId) {
      base = base.filter((res) => res.collectionIds.includes(selectedCollectionId));
    }

    if (selectedTagIds.length > 0) {
      base = base.filter((res) => selectedTagIds.every((id) => res.tagIds.includes(id)));
    }

    if (selectedTypes.length > 0) {
      base = base.filter((res) => selectedTypes.includes(res.resourceType));
    }

    const q = searchQuery.trim().toLowerCase();
    if (q) {
      base = base.filter((res) => {
        const tagNames = res.tagIds.map((id) => tagMap.get(id)?.name.toLowerCase() ?? "").join(" ");
        return (
          res.title.toLowerCase().includes(q) ||
          res.description.toLowerCase().includes(q) ||
          (res.url?.toLowerCase().includes(q) ?? false) ||
          (res.domain?.toLowerCase().includes(q) ?? false) ||
          tagNames.includes(q)
        );
      });
    }

    return [...base].sort((a, b) => {
      switch (sortBy) {
        case "date_asc":
          return a.createdAt.localeCompare(b.createdAt);
        case "title_asc":
          return a.title.localeCompare(b.title);
        case "favorites_first":
          if (a.isFavorite !== b.isFavorite) return a.isFavorite ? -1 : 1;
          return b.createdAt.localeCompare(a.createdAt);
        case "type_asc":
          return a.resourceType.localeCompare(b.resourceType);
        default:
          return b.createdAt.localeCompare(a.createdAt);
      }
    });
  }, [
    isLiveMode,
    viewScope,
    demoFavorites,
    demoArchived,
    demoTrashed,
    demoActiveNonTrashed,
    selectedCollectionId,
    selectedTagIds,
    selectedTypes,
    searchQuery,
    sortBy,
    tagMap,
  ]);

  const mappedLiveResources = useMemo(
    () => (isLiveMode ? liveResources.map(mapResourceDtoToView) : []),
    [isLiveMode, liveResources],
  );

  const displayedResources = useMemo(() => {
    if (!isLiveMode) {
      return uiStateMode === "empty" ? [] : demoFilteredResources;
    }
    return mappedLiveResources;
  }, [isLiveMode, uiStateMode, demoFilteredResources, mappedLiveResources]);

  const displayedTotalCount = isLiveMode ? liveTotalCount : displayedResources.length;

  const displayedResourceIds = useMemo(
    () => displayedResources.map((resource) => resource.id),
    [displayedResources],
  );
  const selectedCount = useMemo(
    () => getSelectedResourceCount(selection, displayedTotalCount),
    [selection, displayedTotalCount],
  );
  const allDisplayedSelected = useMemo(
    () => areAllDisplayedSelected(selection, displayedResourceIds),
    [selection, displayedResourceIds],
  );
  const someDisplayedSelected = useMemo(
    () => areSomeDisplayedSelected(selection, displayedResourceIds),
    [selection, displayedResourceIds],
  );

  const selectedTagIdsKey = selectedTagIds.join(",");
  const selectedTypesKey = selectedTypes.join(",");
  const effectiveSearchKey = isLiveMode ? debouncedSearchQuery : searchQuery.trim();

  // Clear selection automatically when switching workspace, view scope, filters, or search
  useEffect(() => {
    setSelection(clearResourceSelection());
  }, [
    activeWorkspaceId,
    viewScope,
    selectedCollectionId,
    selectedTagIdsKey,
    selectedTypesKey,
    effectiveSearchKey,
  ]);

  const handleToggleSelectResource = useCallback(
    (resourceId: string) => {
      setSelection((prev) => toggleResourceSelection(prev, resourceId, displayedTotalCount));
    },
    [displayedTotalCount],
  );

  const handleToggleSelectAllDisplayed = useCallback(() => {
    setSelection((prev) => toggleSelectAllDisplayed(prev, displayedResourceIds));
  }, [displayedResourceIds]);

  const handleSelectAllMatching = useCallback(() => {
    setSelection(selectAllMatchingResources(displayedTotalCount));
  }, [displayedTotalCount]);

  const handleClearSelection = useCallback(() => {
    setSelection(clearResourceSelection());
  }, []);

  const handleConfirmBulkDelete = useCallback(async () => {
    if (selectedCount <= 0 || isBulkDeleting) return;
    const deleteMode: "trash" | "permanent" = viewScope === "trash" ? "permanent" : "trash";

    if (!isLiveMode) {
      const targetIds = new Set(
        displayedResources
          .filter((res) => isResourceSelected(selection, res.id))
          .map((res) => res.id),
      );
      if (targetIds.size === 0) return;

      if (deleteMode === "permanent") {
        setDemoResources((prev) => prev.filter((item) => !targetIds.has(item.id)));
        pushToast(
          targetIds.size === 1
            ? t("bulk.deletedPermanentlySingular", { count: targetIds.size })
            : t("bulk.deletedPermanentlyPlural", { count: targetIds.size }),
        );
      } else {
        const now = new Date().toISOString();
        setDemoResources((prev) =>
          prev.map((item) =>
            targetIds.has(item.id) ? { ...item, isTrashed: true, updatedAt: now } : item,
          ),
        );
        pushToast(
          targetIds.size === 1
            ? t("bulk.movedToTrashSingular", { count: targetIds.size })
            : t("bulk.movedToTrashPlural", { count: targetIds.size }),
        );
      }
      if (detailResourceId && targetIds.has(detailResourceId)) {
        setDetailResourceId(null);
      }
      setSelection(clearResourceSelection());
      return;
    }

    setIsBulkDeleting(true);
    try {
      const payload =
        selection.mode === "all_matching"
          ? {
              mode: deleteMode,
              selectAllMatching: true as const,
              filter: {
                q: debouncedSearchQuery || undefined,
                view: viewScope,
                collectionId:
                  viewScope === "all" && selectedCollectionId ? selectedCollectionId : undefined,
                tagIds: selectedTagIds.length > 0 ? selectedTagIds : undefined,
                resourceTypes: selectedTypes.length > 0 ? selectedTypes : undefined,
              },
              excludedIds: Array.from(selection.excludedIds),
            }
          : {
              mode: deleteMode,
              ids: Array.from(selection.selectedIds),
            };

      const result = await apiClient.bulkDeleteResources(activeWorkspaceId, payload);
      if (detailResourceId && result.deletedIds.includes(detailResourceId)) {
        setDetailResourceId(null);
      }
      setSelection(clearResourceSelection());
      await refreshLiveWorkspace();

      if (result.failed.length > 0 && result.deletedCount > 0) {
        pushToast(
          t("bulk.partialFailureToast", {
            deleted: result.deletedCount,
            failed: result.failed.length,
          }),
          { variant: "error" },
        );
      } else if (result.failed.length > 0 && result.deletedCount === 0) {
        pushToast(t("bulk.allFailedToast", { failed: result.failed.length }), { variant: "error" });
      } else if (result.truncated) {
        pushToast(t("bulk.truncatedBatchToast", { count: result.deletedCount }));
      } else if (deleteMode === "permanent") {
        pushToast(
          result.deletedCount === 1
            ? t("bulk.deletedPermanentlySingular", { count: result.deletedCount })
            : t("bulk.deletedPermanentlyPlural", { count: result.deletedCount }),
        );
      } else {
        pushToast(
          result.deletedCount === 1
            ? t("bulk.movedToTrashSingular", { count: result.deletedCount })
            : t("bulk.movedToTrashPlural", { count: result.deletedCount }),
        );
      }
    } catch (error) {
      if (isUnauthorizedError(error)) {
        handleUnauthorized();
        return;
      }
      throw error;
    } finally {
      setIsBulkDeleting(false);
    }
  }, [
    selectedCount,
    isBulkDeleting,
    viewScope,
    isLiveMode,
    displayedResources,
    selection,
    detailResourceId,
    debouncedSearchQuery,
    selectedCollectionId,
    selectedTagIds,
    selectedTypes,
    activeWorkspaceId,
    refreshLiveWorkspace,
    pushToast,
    handleUnauthorized,
    t,
  ]);

  const statsValues = useMemo(() => {
    if (isLiveMode) {
      return {
        totalResources: liveStats?.totalResources ?? 0,
        favoritesCount: liveStats?.favoritesCount ?? 0,
        collectionsCount: liveStats?.collectionsCount ?? collections.length,
        tagsUsedCount: liveStats?.tagsUsedCount ?? 0,
        archivedCount: liveStats?.archivedCount ?? 0,
        trashedCount: liveStats?.trashedCount ?? 0,
      };
    }
    return {
      totalResources: demoActiveNonTrashed.length,
      favoritesCount: demoFavorites.length,
      collectionsCount: collections.length,
      tagsUsedCount: demoUsedTagsCount,
      archivedCount: demoArchived.length,
      trashedCount: demoTrashed.length,
    };
  }, [
    isLiveMode,
    liveStats,
    collections.length,
    demoActiveNonTrashed.length,
    demoFavorites.length,
    demoUsedTagsCount,
    demoArchived.length,
    demoTrashed.length,
  ]);

  const collectionCountsMap = useMemo(() => {
    if (isLiveMode) {
      return new Map(collections.map((col) => [col.id, col.resourceCount ?? 0]));
    }
    return demoCollectionCounts;
  }, [isLiveMode, collections, demoCollectionCounts]);

  const activeFilterCount = selectedTagIds.length + selectedTypes.length;
  const hasAnyActiveFilter =
    activeFilterCount > 0 || searchQuery.trim().length > 0 || selectedCollectionId !== null;

  const selectedCollection = useMemo(
    () => collections.find((c) => c.id === selectedCollectionId) ?? null,
    [collections, selectedCollectionId],
  );

  const viewTitle = useMemo(() => {
    if (viewScope === "favorites") return t("nav.favorites");
    if (viewScope === "archive") return t("nav.archive");
    if (viewScope === "trash") return t("nav.trash");
    if (selectedCollection) return selectedCollection.name;
    return t("nav.resources");
  }, [viewScope, selectedCollection, t]);

  const sectionHeading = useMemo(() => {
    if (viewScope === "favorites") return t("nav.favoriteResources");
    if (viewScope === "archive") return t("nav.archivedResources");
    if (viewScope === "trash") return t("nav.trash");
    if (selectedCollection) return selectedCollection.name;
    return t("nav.allResources");
  }, [viewScope, selectedCollection, t]);

  const detailResource = useMemo(() => {
    if (!detailResourceId) return null;
    if (isLiveMode) {
      const fromList = mappedLiveResources.find((r) => r.id === detailResourceId) ?? null;
      if (detailFreshResource && detailFreshResource.id === detailResourceId) {
        return detailFreshResource;
      }
      return fromList;
    }
    return demoResources.find((r) => r.id === detailResourceId) ?? null;
  }, [isLiveMode, detailResourceId, mappedLiveResources, detailFreshResource, demoResources]);

  // ── Navigation & Filter Handlers ───────────────────────────────────────
  const handleToggleSidebar = () => {
    if (typeof window !== "undefined" && window.innerWidth < 1024) {
      setMobileDrawerOpen((prev) => !prev);
    } else {
      setDesktopSidebarOpen((prev) => !prev);
    }
  };

  const handleToggleTag = (tagId: string) => {
    setSelectedTagIds((prev) =>
      prev.includes(tagId) ? prev.filter((id) => id !== tagId) : [...prev, tagId],
    );
  };

  const handleToggleType = (type: BuiltInResourceTypeSlug) => {
    setSelectedTypes((prev) =>
      prev.includes(type) ? prev.filter((item) => item !== type) : [...prev, type],
    );
  };

  const handleSelectCollectionFilter = (collectionId: string | null) => {
    setViewScope("all");
    setSelectedCollectionId(collectionId);
    if (!isLiveMode) setUiStateMode("ready");
  };

  const handleResetFilters = () => {
    setSearchQuery("");
    setDebouncedSearchQuery("");
    setSelectedTagIds([]);
    setSelectedTypes([]);
    setSelectedCollectionId(null);
    setViewScope("all");
    if (!isLiveMode) setUiStateMode("ready");
  };

  const handleSelectWorkspace = (wsId: string) => {
    if (wsId === activeWorkspaceId) return;
    setActiveWorkspaceId(wsId);
    setSelectedCollectionId(null);
    setSelectedTagIds([]);
    setSelectedTypes([]);
    setSearchQuery("");
    setDebouncedSearchQuery("");
    setViewScope("all");
    setDetailResourceId(null);
    pushToast(t("toast.switchedWorkspace"));
  };

  // ── Resource Mutation Handlers ─────────────────────────────────────────
  const handleToggleFavorite = async (resourceId: string) => {
    if (!isLiveMode) {
      let nextFav = false;
      let title = "Resource";
      setDemoResources((prev) =>
        prev.map((item) => {
          if (item.id !== resourceId) return item;
          nextFav = !item.isFavorite;
          title = item.title;
          return { ...item, isFavorite: nextFav, updatedAt: new Date().toISOString() };
        }),
      );
      pushToast(
        nextFav ? t("toast.addedFavorite", { title }) : t("toast.removedFavorite", { title }),
      );
      return;
    }

    const current = mappedLiveResources.find((r) => r.id === resourceId);
    try {
      const updated = await apiClient.toggleFavoriteResource(activeWorkspaceId, resourceId, {
        isFavorite: current ? !current.isFavorite : undefined,
      });
      if (detailResourceId === resourceId) {
        setDetailFreshResource(mapResourceDtoToView(updated));
      }
      await refreshLiveWorkspace();
      pushToast(
        updated.isFavorite
          ? t("toast.addedFavorite", { title: updated.title })
          : t("toast.removedFavorite", { title: updated.title }),
      );
    } catch (error) {
      if (isUnauthorizedError(error)) {
        handleUnauthorized();
        return;
      }
      pushToast(getErrorMessage(error, "Could not update favorite status."), { variant: "error" });
    }
  };

  const handleToggleArchive = async (resourceId: string) => {
    if (!isLiveMode) {
      const previous = demoResources.find((r) => r.id === resourceId);
      if (!previous) return;
      const nextArchived = !previous.isArchived;

      setDemoResources((prev) =>
        prev.map((item) =>
          item.id === resourceId
            ? { ...item, isArchived: nextArchived, updatedAt: new Date().toISOString() }
            : item,
        ),
      );
      pushToast(
        nextArchived
          ? t("toast.archived", { title: previous.title })
          : t("toast.unarchived", { title: previous.title }),
        {
          label: t("toast.undo"),
          onUndo: () => {
            setDemoResources((prev) =>
              prev.map((item) =>
                item.id === resourceId ? { ...item, isArchived: previous.isArchived } : item,
              ),
            );
          },
        },
      );
      return;
    }

    const previous = mappedLiveResources.find((r) => r.id === resourceId) ?? detailResource;
    const prevArchived = previous?.isArchived ?? false;
    const nextArchived = !prevArchived;

    try {
      const updated = await apiClient.toggleArchiveResource(activeWorkspaceId, resourceId, {
        isArchived: nextArchived,
      });
      if (detailResourceId === resourceId) {
        setDetailFreshResource(mapResourceDtoToView(updated));
      }
      await refreshLiveWorkspace();
      pushToast(
        updated.isArchived
          ? t("toast.archived", { title: updated.title })
          : t("toast.unarchived", { title: updated.title }),
        {
          label: t("toast.undo"),
          onUndo: () => {
            void apiClient
              .toggleArchiveResource(activeWorkspaceId, resourceId, {
                isArchived: prevArchived,
              })
              .then(() => refreshLiveWorkspace())
              .catch((err) => {
                pushToast(getErrorMessage(err, "Could not undo archive change."), {
                  variant: "error",
                });
              });
          },
        },
      );
    } catch (error) {
      if (isUnauthorizedError(error)) {
        handleUnauthorized();
        return;
      }
      pushToast(getErrorMessage(error, "Could not update archive status."), { variant: "error" });
    }
  };

  const handleMoveToTrash = async (resourceId: string) => {
    if (!isLiveMode) {
      const previous = demoResources.find((r) => r.id === resourceId);
      if (!previous) return;

      setDemoResources((prev) =>
        prev.map((item) =>
          item.id === resourceId
            ? { ...item, isTrashed: true, updatedAt: new Date().toISOString() }
            : item,
        ),
      );
      setSelection((prev) =>
        pruneSelectionIds(prev, [resourceId], Math.max(0, displayedTotalCount - 1)),
      );
      pushToast(t("toast.movedToTrash", { title: previous.title }), {
        label: t("toast.undo"),
        onUndo: () => {
          setDemoResources((prev) =>
            prev.map((item) => (item.id === resourceId ? { ...item, isTrashed: false } : item)),
          );
        },
      });
      return;
    }

    try {
      const updated = await apiClient.moveResourceToTrash(activeWorkspaceId, resourceId);
      setSelection((prev) =>
        pruneSelectionIds(prev, [resourceId], Math.max(0, displayedTotalCount - 1)),
      );
      if (detailResourceId === resourceId) {
        setDetailResourceId(null);
      }
      await refreshLiveWorkspace();
      pushToast(t("toast.movedToTrash", { title: updated.title }), {
        label: t("toast.undo"),
        onUndo: () => {
          void apiClient
            .restoreResourceFromTrash(activeWorkspaceId, resourceId)
            .then(() => refreshLiveWorkspace())
            .catch((err) => {
              pushToast(getErrorMessage(err, "Could not restore resource."), { variant: "error" });
            });
        },
      });
    } catch (error) {
      if (isUnauthorizedError(error)) {
        handleUnauthorized();
        return;
      }
      pushToast(getErrorMessage(error, "Could not move resource to Trash."), { variant: "error" });
    }
  };

  const handleRestoreFromTrash = async (resourceId: string) => {
    if (!isLiveMode) {
      const target = demoResources.find((r) => r.id === resourceId);
      setDemoResources((prev) =>
        prev.map((item) =>
          item.id === resourceId
            ? { ...item, isTrashed: false, updatedAt: new Date().toISOString() }
            : item,
        ),
      );
      if (target) pushToast(t("toast.restored", { title: target.title }));
      return;
    }

    try {
      const restored = await apiClient.restoreResourceFromTrash(activeWorkspaceId, resourceId);
      if (detailResourceId === resourceId) {
        setDetailFreshResource(mapResourceDtoToView(restored));
      }
      await refreshLiveWorkspace();
      pushToast(t("toast.restored", { title: restored.title }));
    } catch (error) {
      if (isUnauthorizedError(error)) {
        handleUnauthorized();
        return;
      }
      pushToast(getErrorMessage(error, "Could not restore resource."), { variant: "error" });
    }
  };

  const handleDeletePermanently = async (resourceId: string) => {
    if (!isLiveMode) {
      const target = demoResources.find((r) => r.id === resourceId);
      setDemoResources((prev) => prev.filter((item) => item.id !== resourceId));
      setSelection((prev) =>
        pruneSelectionIds(prev, [resourceId], Math.max(0, displayedTotalCount - 1)),
      );
      if (target) pushToast(t("toast.deletedPermanently", { title: target.title }));
      return;
    }

    const target = mappedLiveResources.find((r) => r.id === resourceId) ?? detailResource;
    try {
      await apiClient.deleteResourcePermanently(activeWorkspaceId, resourceId);
      setSelection((prev) =>
        pruneSelectionIds(prev, [resourceId], Math.max(0, displayedTotalCount - 1)),
      );
      if (detailResourceId === resourceId) {
        setDetailResourceId(null);
      }
      await refreshLiveWorkspace();
      pushToast(t("toast.deletedPermanently", { title: target?.title ?? "resource" }));
    } catch (error) {
      if (isUnauthorizedError(error)) {
        handleUnauthorized();
        return;
      }
      pushToast(getErrorMessage(error, "Could not permanently delete resource."), {
        variant: "error",
      });
    }
  };

  const handleEmptyTrash = async () => {
    if (!isLiveMode) {
      const trashCount = demoTrashed.length;
      if (trashCount === 0) return;
      setDemoResources((prev) =>
        prev.filter((item) => !(item.workspaceId === activeWorkspace.id && item.isTrashed)),
      );
      setSelection(clearResourceSelection());
      pushToast(`Emptied ${trashCount} trashed resource${trashCount === 1 ? "" : "s"}`);
      return;
    }

    try {
      const result = await apiClient.emptyTrash(activeWorkspaceId);
      setSelection(clearResourceSelection());
      await refreshLiveWorkspace();
      pushToast(
        `Emptied ${result.deletedCount} trashed resource${result.deletedCount === 1 ? "" : "s"}`,
      );
    } catch (error) {
      if (isUnauthorizedError(error)) {
        handleUnauthorized();
        return;
      }
      pushToast(getErrorMessage(error, "Could not empty Trash."), { variant: "error" });
    }
  };

  const handleSaveResource = async (values: ResourceFormValues, editingId?: string) => {
    if (!isLiveMode) {
      const now = new Date().toISOString();
      if (editingId) {
        setDemoResources((prev) =>
          prev.map((item) =>
            item.id === editingId
              ? {
                  ...item,
                  title: values.title,
                  url: values.url ?? undefined,
                  domain: extractDomain(values.url),
                  description: values.description || "Saved resource in your vault.",
                  notes: values.notes ?? undefined,
                  resourceType: values.resourceType,
                  resourceTypeLabel: RESOURCE_TYPE_LABELS[values.resourceType],
                  collectionIds: values.collectionIds,
                  tagIds: values.tagIds,
                  isFavorite: values.isFavorite,
                  version: item.version + 1,
                  updatedAt: now,
                }
              : item,
          ),
        );
        pushToast(t("toast.updatedResource", { title: values.title }));
      } else {
        const created: DashboardViewResource = {
          id: `res-${Date.now()}`,
          workspaceId: activeWorkspace.id,
          title: values.title,
          url: values.url ?? undefined,
          domain: extractDomain(values.url),
          description: values.description || "Saved resource in your vault.",
          notes: values.notes ?? undefined,
          resourceType: values.resourceType,
          resourceTypeLabel: RESOURCE_TYPE_LABELS[values.resourceType],
          emblemKey: values.resourceType,
          collectionIds: values.collectionIds,
          tagIds: values.tagIds,
          isFavorite: values.isFavorite,
          isArchived: false,
          isTrashed: false,
          version: 1,
          createdAt: now,
          updatedAt: now,
        };
        setDemoResources((prev) => [created, ...prev]);
        setUiStateMode("ready");
        pushToast(t("toast.savedResource", { title: values.title }));
      }
      return;
    }

    try {
      if (editingId) {
        const updated = await apiClient.updateResource(activeWorkspaceId, editingId, {
          expectedVersion: values.expectedVersion ?? editingResource?.version ?? 1,
          title: values.title,
          url: values.url ?? null,
          description: values.description || null,
          notes: values.notes ?? null,
          resourceTypeSlug: values.resourceType,
          collectionIds: values.collectionIds,
          tagIds: values.tagIds,
          isFavorite: values.isFavorite,
        });
        if (detailResourceId === editingId) {
          setDetailFreshResource(mapResourceDtoToView(updated));
        }
        await refreshLiveWorkspace();
        pushToast(t("toast.updatedResource", { title: updated.title }));
      } else {
        const created = await apiClient.createResource(activeWorkspaceId, {
          title: values.title,
          url: values.url ?? null,
          description: values.description || null,
          notes: values.notes ?? null,
          resourceTypeSlug: values.resourceType,
          collectionIds: values.collectionIds,
          tagIds: values.tagIds,
          isFavorite: values.isFavorite,
        });
        if (viewScope === "archive" || viewScope === "trash") {
          setViewScope("all");
          setSelectedCollectionId(null);
        }
        await refreshLiveWorkspace();
        pushToast(t("toast.savedResource", { title: created.title }));
      }
    } catch (error) {
      if (isUnauthorizedError(error)) {
        handleUnauthorized();
        return;
      }
      // Re-throw so ResourceFormDialog renders validation errors & 409 VERSION_CONFLICT banner cleanly.
      throw error;
    }
  };

  const handleReloadResource = async (
    resourceId: string,
  ): Promise<DashboardViewResource | null> => {
    if (!isLiveMode) {
      return demoResources.find((r) => r.id === resourceId) ?? null;
    }
    const freshDto = await apiClient.getResource(activeWorkspaceId, resourceId);
    const mapped = mapResourceDtoToView(freshDto);
    setLiveResources((prev) => prev.map((item) => (item.id === freshDto.id ? freshDto : item)));
    setEditingResource(mapped);
    if (detailResourceId === resourceId) {
      setDetailFreshResource(mapped);
    }
    return mapped;
  };

  // ── Collection CRUD Handlers ───────────────────────────────────────────
  const handleSubmitCollection = async (
    values: CollectionFormValues,
    editing?: DashboardViewCollection | null,
  ) => {
    if (!isLiveMode) {
      if (editing) {
        setDemoCollections((prev) =>
          prev.map((col) =>
            col.id === editing.id
              ? { ...col, name: values.name, icon: values.icon, description: values.description }
              : col,
          ),
        );
        pushToast(t("toast.updatedCollection", { name: values.name }));
      } else {
        const created: DashboardViewCollection = {
          id: `col-${Date.now()}`,
          name: values.name,
          icon: values.icon,
          description: values.description,
        };
        setDemoCollections((prev) => [...prev, created]);
        pushToast(t("toast.createdCollection", { name: values.name }));
      }
      return;
    }

    try {
      if (editing) {
        const updated = await apiClient.updateCollection(activeWorkspaceId, editing.id, {
          name: values.name,
          icon: values.icon,
          description: values.description ?? null,
          expectedVersion: editing.version,
        });
        await refreshLiveWorkspace();
        pushToast(t("toast.updatedCollection", { name: updated.name }));
      } else {
        const created = await apiClient.createCollection(activeWorkspaceId, {
          name: values.name,
          icon: values.icon,
          description: values.description ?? null,
        });
        await refreshLiveWorkspace();
        pushToast(t("toast.createdCollection", { name: created.name }));
      }
    } catch (error) {
      if (isUnauthorizedError(error)) {
        handleUnauthorized();
        return;
      }
      throw error;
    }
  };

  const handleDeleteCollection = async (collection: DashboardViewCollection) => {
    if (!isLiveMode) {
      setDemoCollections((prev) => prev.filter((col) => col.id !== collection.id));
      if (selectedCollectionId === collection.id) {
        setSelectedCollectionId(null);
      }
      pushToast(t("toast.deletedCollection", { name: collection.name }));
      return;
    }

    try {
      await apiClient.deleteCollection(activeWorkspaceId, collection.id);
      if (selectedCollectionId === collection.id) {
        setSelectedCollectionId(null);
      }
      await refreshLiveWorkspace();
      pushToast(t("toast.deletedCollection", { name: collection.name }));
    } catch (error) {
      if (isUnauthorizedError(error)) {
        handleUnauthorized();
        return;
      }
      pushToast(getErrorMessage(error, "Could not delete collection."), { variant: "error" });
    }
  };

  // ── Tag CRUD Handlers ──────────────────────────────────────────────────
  const handleCreateTagInline = async (name: string, color: TagTone): Promise<DashboardViewTag> => {
    if (!isLiveMode) {
      const created: DashboardViewTag = {
        id: `tag-${Date.now()}`,
        name,
        tone: color,
      };
      setDemoTags((prev) => [...prev, created]);
      pushToast(t("toast.createdTag", { name }));
      return created;
    }

    try {
      const createdDto = await apiClient.createTag(activeWorkspaceId, { name, color });
      setLiveTags((prev) => [...prev, createdDto].sort((a, b) => a.name.localeCompare(b.name)));
      pushToast(t("toast.createdTag", { name: createdDto.name }));
      return mapTagDtoToView(createdDto);
    } catch (error) {
      if (isUnauthorizedError(error)) {
        handleUnauthorized();
      }
      throw error;
    }
  };

  const handleCreateTagFromDialog = async (name: string, color: TagTone): Promise<void> => {
    await handleCreateTagInline(name, color);
    if (isLiveMode) {
      await loadWorkspaceMetadata(activeWorkspaceId).catch(() => undefined);
    }
  };

  const handleDeleteTag = async (tagId: string): Promise<void> => {
    if (!isLiveMode) {
      const target = demoTags.find((t) => t.id === tagId);
      setDemoTags((prev) => prev.filter((t) => t.id !== tagId));
      setSelectedTagIds((prev) => prev.filter((id) => id !== tagId));
      if (target) pushToast(t("toast.deletedTag", { name: target.name }));
      return;
    }

    try {
      const target = tags.find((t) => t.id === tagId);
      await apiClient.deleteTag(activeWorkspaceId, tagId);
      setSelectedTagIds((prev) => prev.filter((id) => id !== tagId));
      await refreshLiveWorkspace();
      pushToast(t("toast.deletedTag", { name: target?.name ?? "tag" }));
    } catch (error) {
      if (isUnauthorizedError(error)) {
        handleUnauthorized();
        return;
      }
      throw error;
    }
  };

  // ── Workspace & Auth Handlers ──────────────────────────────────────────
  const handleCreateWorkspace = async (name: string): Promise<void> => {
    if (!isLiveMode) {
      const created: DashboardViewWorkspace = {
        id: `ws-${Date.now()}`,
        name,
        slug: name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
        type: "team",
        role: "owner",
        hostLabel,
      };
      setDemoWorkspaces((prev) => [...prev, created]);
      setActiveWorkspaceId(created.id);
      setSelectedCollectionId(null);
      setViewScope("all");
      pushToast(t("toast.createdWorkspace", { name }));
      return;
    }

    try {
      const created = await apiClient.createWorkspace({ name });
      setLiveWorkspaces((prev) => [...prev, created]);
      setActiveWorkspaceId(created.id);
      setSelectedCollectionId(null);
      setSelectedTagIds([]);
      setSelectedTypes([]);
      setSearchQuery("");
      setDebouncedSearchQuery("");
      setViewScope("all");
      pushToast(t("toast.createdWorkspace", { name: created.name }));
    } catch (error) {
      if (isUnauthorizedError(error)) {
        handleUnauthorized();
        return;
      }
      throw error;
    }
  };

  const handleSignOut = async () => {
    try {
      await apiClient.signOut();
    } catch {
      // Proceed to redirect even if session was already cleared.
    } finally {
      window.location.assign("/sign-in");
    }
  };

  const handleRefresh = () => {
    if (!isLiveMode) {
      setUiStateMode("loading");
      window.setTimeout(() => {
        setUiStateMode("ready");
        pushToast(t("toast.workspaceSynchronized"));
      }, 450);
      return;
    }
    void Promise.all([
      refreshLiveWorkspace({ toastOnSuccess: t("toast.workspaceSynced") }),
      sync.syncNow(),
    ]);
  };

  const handleLoadMore = async () => {
    if (!isLiveMode || !activeWorkspaceId || !liveNextCursor || isLoadingMore) return;
    setIsLoadingMore(true);
    try {
      await loadWorkspaceResources(activeWorkspaceId, buildCurrentQuery(liveNextCursor), {
        append: true,
      });
    } catch (error) {
      if (isUnauthorizedError(error)) {
        handleUnauthorized();
        return;
      }
      pushToast(getErrorMessage(error, "Could not load more resources."), { variant: "error" });
    } finally {
      setIsLoadingMore(false);
    }
  };

  const handleImportComplete = (result: ImportExecuteResultDto) => {
    void refreshLiveWorkspace();
    pushToast(
      t("toast.importedSummary", {
        created: result.created,
        updated: result.updated,
        skipped: result.skipped,
      }),
    );
  };

  const handleExportComplete = (filename: string) => {
    pushToast(t("toast.exported", { filename }));
  };

  const openImportExport = (tab: "import" | "export" = "import") => {
    setImportExportInitialTab(tab);
    setImportExportOpen(true);
  };

  // ── Determine main pane visual state ───────────────────────────────────
  const effectiveMainState: UiStateMode = isLiveMode
    ? isWorkspaceLoading
      ? "loading"
      : loadError
        ? "error"
        : "ready"
    : uiStateMode;

  const sidebarProps = {
    mode,
    currentUser,
    workspaces,
    activeWorkspace,
    canWrite,
    onSelectWorkspace: handleSelectWorkspace,
    onOpenCreateWorkspace: () => setWorkspaceDialogOpen(true),
    onOpenImportExport: openImportExport,
    onSignOut: () => void handleSignOut(),
    sidebarSearch: searchQuery,
    onSidebarSearchChange: setSearchQuery,
    searchInputRef: sidebarSearchRef,
    collections,
    collectionCounts: collectionCountsMap,
    allResourcesCount: statsValues.totalResources,
    favoritesCount: statsValues.favoritesCount,
    archiveCount: statsValues.archivedCount,
    trashCount: statsValues.trashedCount,
    tags,
    viewScope,
    selectedCollectionId,
    selectedTagIds,
    onSelectScope: (scope: ViewScope) => {
      setViewScope(scope);
      if (!isLiveMode) setUiStateMode("ready");
    },
    onSelectCollection: (collectionId: string | null) => {
      setSelectedCollectionId(collectionId);
      if (!isLiveMode) setUiStateMode("ready");
    },
    onToggleTag: handleToggleTag,
    onOpenCreateCollection: () => {
      setEditingCollection(null);
      setCollectionDialogOpen(true);
    },
    onOpenEditCollection: (collection: DashboardViewCollection) => {
      setEditingCollection(collection);
      setCollectionDialogOpen(true);
    },
    onDeleteCollection: (collection: DashboardViewCollection) => {
      void handleDeleteCollection(collection);
    },
    onOpenCreateTag: () => setTagDialogOpen(true),
  };

  return (
    <div className="flex h-screen w-full overflow-hidden bg-[#171717] text-[#FAFAFA]">
      {/* Desktop Persistent Collapsible Sidebar */}
      <aside
        aria-label="Workspace sidebar"
        className={cn(
          "hidden shrink-0 transition-[width] duration-200 lg:block",
          desktopSidebarOpen ? "w-[252px]" : "w-0 overflow-hidden",
        )}
      >
        <div className="h-full w-[252px]">
          <DashboardSidebar {...sidebarProps} />
        </div>
      </aside>

      {/* Tablet & Mobile Slide-Over Sidebar Drawer */}
      <Dialog open={mobileDrawerOpen} onOpenChange={setMobileDrawerOpen}>
        <SheetContent side="left" hideClose className="p-0 lg:hidden">
          <DialogTitle className="sr-only">Workspace navigation</DialogTitle>
          <DashboardSidebar
            {...sidebarProps}
            onNavigateComplete={() => setMobileDrawerOpen(false)}
            onCloseDrawer={() => setMobileDrawerOpen(false)}
          />
        </SheetContent>
      </Dialog>

      {/* Main Inset Content Panel (#0A0A0A) matching reference-dashboard.png */}
      <div
        className={cn(
          "flex min-w-0 flex-1 flex-col overflow-hidden bg-[#0A0A0A] sm:m-2 sm:rounded-xl sm:border sm:border-[#222222]",
          desktopSidebarOpen ? "lg:ml-0" : "lg:ml-2",
        )}
      >
        <DashboardToolbar
          mode={mode}
          currentUser={currentUser}
          onSignOut={handleSignOut}
          canWrite={canWrite}
          viewTitle={viewTitle}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          viewMode={viewMode}
          onViewModeChange={setViewMode}
          sortBy={sortBy}
          onSortChange={setSortBy}
          selectedTypes={selectedTypes}
          onToggleType={handleToggleType}
          availableTypes={resourceTypeOptions}
          collections={collections}
          selectedCollectionId={selectedCollectionId}
          onSelectCollectionFilter={handleSelectCollectionFilter}
          tags={tags}
          selectedTagIds={selectedTagIds}
          onToggleTag={handleToggleTag}
          activeFilterCount={activeFilterCount}
          onClearFilters={handleResetFilters}
          onToggleSidebar={handleToggleSidebar}
          onOpenAddResource={() => {
            setEditingResource(null);
            setResourceDialogOpen(true);
          }}
          onOpenImportExport={openImportExport}
          onOpenCreateCollection={() => {
            setEditingCollection(null);
            setCollectionDialogOpen(true);
          }}
          onOpenCreateTag={() => setTagDialogOpen(true)}
          onOpenCreateWorkspace={() => setWorkspaceDialogOpen(true)}
          uiStateMode={uiStateMode}
          onUiStateModeChange={setUiStateMode}
          isRefreshing={isRefreshing}
          syncStatus={sync.syncStatus}
          onRefresh={handleRefresh}
        />

        <main className="flex-1 overflow-y-auto px-4 py-5 sm:px-5">
          {isLiveMode && (sync.syncStatus === "offline" || sync.syncStatus === "error") ? (
            <div
              role="status"
              data-testid="sync-offline-banner"
              className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#F59E0B]/35 bg-[#23190D] px-3.5 py-2.5 text-[12.5px] text-[#FDE68A]"
            >
              <div className="flex items-center gap-2">
                <WifiOff className="h-4 w-4 shrink-0 text-[#F59E0B]" />
                <span>
                  {sync.syncError ?? t("sync.interrupted")}
                  {sync.retryAttempt > 0 ? ` (retry #${sync.retryAttempt})` : ""}
                </span>
              </div>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => {
                  void sync.syncNow().then(() => refreshLiveWorkspace());
                }}
              >
                <RefreshCw className="h-3.5 w-3.5" />
                {t("sync.retrySync")}
              </Button>
            </div>
          ) : null}
          {effectiveMainState === "loading" ? (
            <DashboardLoadingSkeleton />
          ) : effectiveMainState === "error" ? (
            <DashboardErrorState
              message={
                loadError ??
                "Could not reach the ResourceVault server. Your unsaved changes remain safe—retry when ready."
              }
              onRetry={() => {
                if (isLiveMode) {
                  void refreshLiveWorkspace({ showSkeleton: true });
                } else {
                  setUiStateMode("ready");
                  pushToast(t("toast.connectionRestored"));
                }
              }}
            />
          ) : (
            <div className="space-y-6">
              {/* 4-Column Statistics Cards Row */}
              <StatsCards
                totalResources={statsValues.totalResources}
                favoritesCount={statsValues.favoritesCount}
                collectionsCount={statsValues.collectionsCount}
                tagsCount={statsValues.tagsUsedCount}
                onSelectAll={() => {
                  setViewScope("all");
                  setSelectedCollectionId(null);
                }}
                onSelectFavorites={() => {
                  setViewScope("favorites");
                  setSelectedCollectionId(null);
                }}
              />

              {/* Active Filter Chips (only rendered when filters are active) */}
              {hasAnyActiveFilter ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[12px] text-[#737373]">Active filters:</span>
                  {selectedCollection ? (
                    <Badge tone="neutral" size="sidebar" className="gap-1.5">
                      <span>{selectedCollection.name}</span>
                      <button
                        type="button"
                        aria-label={`Remove ${selectedCollection.name} filter`}
                        onClick={() => setSelectedCollectionId(null)}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </Badge>
                  ) : null}
                  {selectedTagIds.map((id) => {
                    const tag = tagMap.get(id);
                    if (!tag) return null;
                    return (
                      <Badge key={id} tone={tag.tone} size="sidebar" className="gap-1.5">
                        <span>{tag.name}</span>
                        <button
                          type="button"
                          aria-label={`Remove ${tag.name} tag filter`}
                          onClick={() => handleToggleTag(id)}
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </Badge>
                    );
                  })}
                  {selectedTypes.map((type) => (
                    <Badge key={type} tone="neutral" size="sidebar" className="gap-1.5">
                      <span>{RESOURCE_TYPE_LABELS[type]}</span>
                      <button
                        type="button"
                        aria-label={`Remove ${RESOURCE_TYPE_LABELS[type]} type filter`}
                        onClick={() => handleToggleType(type)}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </Badge>
                  ))}
                  {searchQuery.trim().length > 0 ? (
                    <Badge tone="neutral" size="sidebar" className="gap-1.5">
                      <span>Search: &ldquo;{searchQuery.trim()}&rdquo;</span>
                      <button
                        type="button"
                        aria-label="Remove search filter"
                        onClick={() => {
                          setSearchQuery("");
                          setDebouncedSearchQuery("");
                        }}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </Badge>
                  ) : null}
                  <button
                    type="button"
                    onClick={handleResetFilters}
                    className="ml-1 text-[12px] font-medium text-[#60A5FA] hover:underline"
                  >
                    Clear all
                  </button>
                </div>
              ) : null}

              {/* Section Heading + Select All & Optional Trash Purge Button */}
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h2 className="text-[16px] font-semibold tracking-[-0.015em] text-[#FAFAFA]">
                    {sectionHeading}
                  </h2>
                  <p className="mt-0.5 text-[12.5px] text-[#737373] tabular-nums">
                    {displayedTotalCount === 1
                      ? t("toolbar.resourceCountSingular", { count: displayedTotalCount })
                      : t("toolbar.resourceCountPlural", { count: displayedTotalCount })}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {displayedResources.length > 0 && canWrite ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      data-testid="select-all-displayed"
                      aria-pressed={allDisplayedSelected}
                      onClick={handleToggleSelectAllDisplayed}
                    >
                      {allDisplayedSelected ? (
                        <CheckSquare className="h-3.5 w-3.5 text-[#60A5FA]" />
                      ) : someDisplayedSelected ? (
                        <MinusSquare className="h-3.5 w-3.5 text-[#60A5FA]" />
                      ) : (
                        <Square className="h-3.5 w-3.5 text-[#8C8C8C]" />
                      )}
                      <span>
                        {allDisplayedSelected ? t("bulk.deselectAll") : t("bulk.selectAll")}
                      </span>
                    </Button>
                  ) : null}

                  {viewScope === "trash" && displayedResources.length > 0 && canWrite ? (
                    <Button variant="destructive" size="sm" onClick={() => void handleEmptyTrash()}>
                      <Trash2 className="h-3.5 w-3.5" />
                      {t("toolbar.emptyTrash")}
                    </Button>
                  ) : null}
                </div>
              </div>

              {/* Contextual Bulk Action Toolbar (visible only when >= 1 resource selected) */}
              {canWrite && selectedCount > 0 ? (
                <BulkActionToolbar
                  selectedCount={selectedCount}
                  displayedCount={displayedResources.length}
                  totalMatchingCount={displayedTotalCount}
                  selectionMode={selection.mode}
                  allDisplayedSelected={allDisplayedSelected}
                  isTrashView={viewScope === "trash"}
                  isBusy={isBulkDeleting}
                  canDelete={canWrite}
                  onToggleSelectAllDisplayed={handleToggleSelectAllDisplayed}
                  onSelectAllMatching={handleSelectAllMatching}
                  onClearSelection={handleClearSelection}
                  onDeleteSelected={() => setBulkDeleteDialogOpen(true)}
                />
              ) : null}

              {/* Resource Grid / List / Empty State */}
              {displayedResources.length === 0 ? (
                <DashboardEmptyState
                  viewScope={viewScope}
                  hasActiveFilters={hasAnyActiveFilter && (isLiveMode || uiStateMode !== "empty")}
                  canWrite={canWrite}
                  onResetFilters={handleResetFilters}
                  onAddResource={() => {
                    setEditingResource(null);
                    setResourceDialogOpen(true);
                  }}
                  onOpenImport={() => openImportExport("import")}
                />
              ) : viewMode === "grid" ? (
                <div
                  data-testid="resource-grid"
                  className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
                >
                  {displayedResources.map((resource) => (
                    <ResourceCard
                      key={resource.id}
                      resource={resource}
                      tagMap={tagMap}
                      canWrite={canWrite}
                      isSelected={isResourceSelected(selection, resource.id)}
                      selectionActive={selectedCount > 0}
                      onToggleSelect={handleToggleSelectResource}
                      onTagClick={handleToggleTag}
                      onSelect={(item) => setDetailResourceId(item.id)}
                      onEdit={(item) => {
                        setEditingResource(item);
                        setResourceDialogOpen(true);
                      }}
                      onToggleFavorite={(id) => void handleToggleFavorite(id)}
                      onToggleArchive={(id) => void handleToggleArchive(id)}
                      onMoveToTrash={(id) => void handleMoveToTrash(id)}
                      onRestoreFromTrash={(id) => void handleRestoreFromTrash(id)}
                      onDeletePermanently={(id) => void handleDeletePermanently(id)}
                    />
                  ))}
                </div>
              ) : (
                <div data-testid="resource-list" className="flex flex-col gap-2.5">
                  {displayedResources.map((resource) => (
                    <ResourceListRow
                      key={resource.id}
                      resource={resource}
                      tagMap={tagMap}
                      canWrite={canWrite}
                      isSelected={isResourceSelected(selection, resource.id)}
                      selectionActive={selectedCount > 0}
                      onToggleSelect={handleToggleSelectResource}
                      onTagClick={handleToggleTag}
                      onSelect={(item) => setDetailResourceId(item.id)}
                      onEdit={(item) => {
                        setEditingResource(item);
                        setResourceDialogOpen(true);
                      }}
                      onToggleFavorite={(id) => void handleToggleFavorite(id)}
                      onToggleArchive={(id) => void handleToggleArchive(id)}
                      onMoveToTrash={(id) => void handleMoveToTrash(id)}
                      onRestoreFromTrash={(id) => void handleRestoreFromTrash(id)}
                      onDeletePermanently={(id) => void handleDeletePermanently(id)}
                    />
                  ))}
                </div>
              )}

              {/* Cursor Pagination Load More */}
              {isLiveMode && liveNextCursor ? (
                <div className="flex justify-center pt-2">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={isLoadingMore}
                    onClick={() => void handleLoadMore()}
                  >
                    {isLoadingMore ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        {t("toolbar.loadingMore")}
                      </>
                    ) : (
                      t("toolbar.loadMore")
                    )}
                  </Button>
                </div>
              ) : null}
            </div>
          )}
        </main>
      </div>

      {/* Modals & Drawers */}
      <ResourceFormDialog
        open={resourceDialogOpen}
        onOpenChange={setResourceDialogOpen}
        editingResource={editingResource}
        collections={collections}
        tags={tags}
        resourceTypeOptions={resourceTypeOptions}
        onSubmit={handleSaveResource}
        onCreateTagInline={canWrite ? handleCreateTagInline : undefined}
        onReloadResource={handleReloadResource}
        onConflictChange={isLiveMode ? handleConflictChange : undefined}
        onFetchMetadata={
          isLiveMode && canWrite
            ? (targetUrl) => apiClient.fetchUrlMetadata(activeWorkspaceId, targetUrl)
            : undefined
        }
      />

      <CollectionFormDialog
        open={collectionDialogOpen}
        onOpenChange={setCollectionDialogOpen}
        editingCollection={editingCollection}
        onSubmit={handleSubmitCollection}
      />

      <TagFormDialog
        open={tagDialogOpen}
        onOpenChange={setTagDialogOpen}
        tags={tags}
        onCreateTag={handleCreateTagFromDialog}
        onDeleteTag={canWrite ? handleDeleteTag : undefined}
      />

      <CreateWorkspaceDialog
        open={workspaceDialogOpen}
        onOpenChange={setWorkspaceDialogOpen}
        onCreate={handleCreateWorkspace}
      />

      <ImportExportDialog
        open={importExportOpen}
        onOpenChange={setImportExportOpen}
        workspaceId={activeWorkspace.id}
        workspaceName={activeWorkspace.name}
        canWrite={canWrite}
        isDemoMode={!isLiveMode}
        initialTab={importExportInitialTab}
        activeFilters={{
          view: viewScope,
          collectionId: selectedCollectionId ?? undefined,
          tagIds: selectedTagIds.length > 0 ? selectedTagIds : undefined,
          q: debouncedSearchQuery || undefined,
        }}
        onImportComplete={handleImportComplete}
        onExportComplete={handleExportComplete}
        onUnauthorized={handleUnauthorized}
      />

      <ResourceDetailDrawer
        resource={detailResource}
        workspaceId={activeWorkspaceId}
        isLiveMode={isLiveMode}
        onClose={() => setDetailResourceId(null)}
        collections={collections}
        tagMap={tagMap}
        canWrite={canWrite}
        onEdit={(item) => {
          setEditingResource(item);
          setResourceDialogOpen(true);
        }}
        onToggleFavorite={(id) => void handleToggleFavorite(id)}
        onToggleArchive={(id) => void handleToggleArchive(id)}
        onMoveToTrash={(id) => void handleMoveToTrash(id)}
        onRestoreFromTrash={(id) => void handleRestoreFromTrash(id)}
        onDeletePermanently={(id) => void handleDeletePermanently(id)}
        onSelectResource={(id) => setDetailResourceId(id)}
      />

      <BulkDeleteConfirmDialog
        open={bulkDeleteDialogOpen}
        onOpenChange={setBulkDeleteDialogOpen}
        selectedCount={selectedCount}
        isPermanent={viewScope === "trash"}
        onConfirm={handleConfirmBulkDelete}
      />

      {/* Success / Error / Undo Toasts */}
      <ToastViewport toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
