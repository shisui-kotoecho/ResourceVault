"use client";

import type { BuiltInResourceTypeSlug, SyncStatus } from "@rv/types";
import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Popover,
  PopoverContent,
  PopoverTrigger,
  cn,
} from "@rv/ui";
import {
  ArrowDownUp,
  ArrowUpDown,
  Building2,
  Check,
  FolderPlus,
  LayoutGrid,
  List,
  LogOut,
  Moon,
  PanelLeft,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  SlidersHorizontal,
  Tag,
  User,
  X,
} from "lucide-react";
import { UserAvatar } from "@/components/profile/user-avatar";
import { useI18n, type MessageKey } from "@/i18n";
import type {
  AuthenticatedUserInfo,
  DashboardSortOption,
  DashboardViewCollection,
  DashboardViewTag,
  ViewMode,
} from "./dashboard-types";
import type { ResourceTypeOption } from "./resource-dialogs";

export type UiStateMode = "ready" | "loading" | "empty" | "error";

const SORT_LABEL_KEYS: Record<DashboardSortOption, MessageKey> = {
  date_desc: "toolbar.sortDate",
  date_asc: "toolbar.sortOldest",
  title_asc: "toolbar.sortTitle",
  favorites_first: "toolbar.sortFavorites",
  type_asc: "toolbar.sortType",
  relevance: "toolbar.sortRelevance",
};

export interface DashboardToolbarProps {
  readonly mode: "live" | "demo";
  readonly currentUser?: AuthenticatedUserInfo;
  readonly onSignOut?: () => void;
  readonly canWrite: boolean;
  readonly viewTitle: string;
  readonly searchQuery: string;
  readonly onSearchChange: (value: string) => void;
  readonly viewMode: ViewMode;
  readonly onViewModeChange: (mode: ViewMode) => void;
  readonly sortBy: DashboardSortOption;
  readonly onSortChange: (sort: DashboardSortOption) => void;
  readonly selectedTypes: readonly BuiltInResourceTypeSlug[];
  readonly onToggleType: (type: BuiltInResourceTypeSlug) => void;
  readonly availableTypes: readonly ResourceTypeOption[];
  readonly collections: readonly DashboardViewCollection[];
  readonly selectedCollectionId: string | null;
  readonly onSelectCollectionFilter: (collectionId: string | null) => void;
  readonly tags: readonly DashboardViewTag[];
  readonly selectedTagIds: readonly string[];
  readonly onToggleTag: (tagId: string) => void;
  readonly activeFilterCount: number;
  readonly onClearFilters: () => void;
  readonly onToggleSidebar: () => void;
  readonly onOpenAddResource: () => void;
  readonly onOpenImportExport: (tab?: "import" | "export") => void;
  readonly onOpenCreateCollection: () => void;
  readonly onOpenCreateTag: () => void;
  readonly onOpenCreateWorkspace: () => void;
  readonly uiStateMode: UiStateMode;
  readonly onUiStateModeChange: (mode: UiStateMode) => void;
  readonly isRefreshing?: boolean;
  readonly syncStatus?: SyncStatus;
  readonly onRefresh: () => void;
}

export function DashboardToolbar({
  mode,
  currentUser,
  onSignOut,
  canWrite,
  viewTitle,
  searchQuery,
  onSearchChange,
  viewMode,
  onViewModeChange,
  sortBy,
  onSortChange,
  selectedTypes,
  onToggleType,
  availableTypes,
  collections,
  selectedCollectionId,
  onSelectCollectionFilter,
  tags,
  selectedTagIds,
  onToggleTag,
  activeFilterCount,
  onClearFilters,
  onToggleSidebar,
  onOpenAddResource,
  onOpenImportExport,
  onOpenCreateCollection,
  onOpenCreateTag,
  onOpenCreateWorkspace,
  uiStateMode,
  onUiStateModeChange,
  isRefreshing = false,
  syncStatus = "synced",
  onRefresh,
}: DashboardToolbarProps) {
  const { t } = useI18n();
  return (
    <header className="shrink-0 border-b border-[#1D1D1D] bg-[#0A0A0A] px-4 py-2.5 sm:px-5 lg:h-[52px] lg:py-0">
      <div className="flex flex-wrap items-center justify-between gap-2.5 lg:h-full lg:flex-nowrap">
        {/* Left: Sidebar Toggle + View Title */}
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            aria-label="Toggle sidebar"
            onClick={onToggleSidebar}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[#A3A3A3] transition-colors hover:bg-[#1A1A1A] hover:text-[#FAFAFA] focus-visible:ring-2 focus-visible:ring-white/30 focus-visible:outline-none"
          >
            <PanelLeft className="h-[17px] w-[17px]" />
          </button>
          <h1 className="truncate text-[15px] font-semibold tracking-[-0.01em] text-[#FAFAFA]">
            {viewTitle}
          </h1>
        </div>

        {/* Right Controls */}
        <div className="flex w-full flex-wrap items-center justify-between gap-2 lg:w-auto lg:flex-nowrap lg:justify-end">
          {/* Global Search Input */}
          <div className="relative min-w-[160px] flex-1 lg:w-[220px] lg:flex-none xl:w-[260px]">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[#737373]" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder={t("toolbar.searchPlaceholder")}
              aria-label="Search workspace resources"
              className="h-8 w-full rounded-lg border border-[#262626] bg-[#121212] pr-7 pl-8 text-[12.5px] text-[#FAFAFA] transition-colors placeholder:text-[#737373] focus-visible:border-[#404040] focus-visible:ring-2 focus-visible:ring-white/15 focus-visible:outline-none"
            />
            {searchQuery ? (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => onSearchChange("")}
                className="absolute top-1/2 right-2 -translate-y-1/2 text-[#737373] hover:text-[#FAFAFA]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </div>

          {/* Grid / List View Segmented Toggle */}
          <div
            role="group"
            aria-label="View layout"
            className="flex h-8 items-center rounded-lg border border-[#262626] bg-[#121212] p-0.5"
          >
            <button
              type="button"
              aria-label="Grid view"
              aria-pressed={viewMode === "grid"}
              onClick={() => onViewModeChange("grid")}
              className={cn(
                "flex h-[26px] w-[26px] items-center justify-center rounded-[5px] transition-colors",
                viewMode === "grid"
                  ? "bg-[#262626] text-[#FAFAFA]"
                  : "text-[#737373] hover:text-[#D4D4D4]",
              )}
            >
              <LayoutGrid className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label="List view"
              aria-pressed={viewMode === "list"}
              onClick={() => onViewModeChange("list")}
              className={cn(
                "flex h-[26px] w-[26px] items-center justify-center rounded-[5px] transition-colors",
                viewMode === "list"
                  ? "bg-[#262626] text-[#FAFAFA]"
                  : "text-[#737373] hover:text-[#D4D4D4]",
              )}
            >
              <List className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Sort Dropdown */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label="Sort resources"
                className="flex h-8 items-center gap-1.5 rounded-lg border border-[#262626] bg-[#121212] px-2.5 text-[12.5px] font-medium text-[#E5E5E5] transition-colors hover:border-[#363636] hover:bg-[#191919]"
              >
                <ArrowUpDown className="h-3.5 w-3.5 text-[#A3A3A3]" />
                <span>{t(SORT_LABEL_KEYS[sortBy])}</span>
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              <DropdownMenuLabel>{t("toolbar.sortBy")}</DropdownMenuLabel>
              {(Object.keys(SORT_LABEL_KEYS) as DashboardSortOption[]).map((option) => (
                <DropdownMenuItem
                  key={option}
                  onSelect={() => onSortChange(option)}
                  className="justify-between"
                >
                  <span>{t(SORT_LABEL_KEYS[option])}</span>
                  {sortBy === option ? <Check className="h-3.5 w-3.5 text-[#FAFAFA]" /> : null}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Filter Popover */}
          <Popover>
            <PopoverTrigger asChild>
              <button
                type="button"
                aria-label="Filter resources"
                className={cn(
                  "flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[12.5px] font-medium transition-colors",
                  activeFilterCount > 0
                    ? "border-[#3B82F6]/50 bg-[#132238] text-[#93C5FD]"
                    : "border-[#262626] bg-[#121212] text-[#E5E5E5] hover:border-[#363636] hover:bg-[#191919]",
                )}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                <span>{t("toolbar.filter")}</span>
                {activeFilterCount > 0 ? (
                  <span className="ml-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-[#3B82F6] px-1 text-[10px] font-semibold text-white">
                    {activeFilterCount}
                  </span>
                ) : null}
              </button>
            </PopoverTrigger>
            <PopoverContent align="end" className="max-h-[75vh] w-80 space-y-4 overflow-y-auto">
              <div className="flex items-center justify-between">
                <span className="text-[13px] font-semibold text-[#FAFAFA]">
                  {t("toolbar.filterResources")}
                </span>
                {activeFilterCount > 0 ? (
                  <button
                    type="button"
                    onClick={onClearFilters}
                    className="text-[11.5px] font-medium text-[#60A5FA] hover:underline"
                  >
                    {t("toolbar.resetAll")}
                  </button>
                ) : null}
              </div>

              {collections.length > 0 ? (
                <div className="space-y-2">
                  <div className="text-[11px] font-semibold tracking-wider text-[#737373] uppercase">
                    {t("toolbar.collection")}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => onSelectCollectionFilter(null)}
                      className={cn(
                        "rounded-md border px-2 py-1 text-[11.5px] font-medium transition-colors",
                        selectedCollectionId === null
                          ? "border-[#FAFAFA]/40 bg-[#2A2A2A] text-[#FAFAFA]"
                          : "border-[#262626] bg-[#121212] text-[#A3A3A3] hover:text-[#FAFAFA]",
                      )}
                    >
                      {t("toolbar.all")}
                    </button>
                    {collections.map((col) => {
                      const active = selectedCollectionId === col.id;
                      return (
                        <button
                          key={col.id}
                          type="button"
                          onClick={() => onSelectCollectionFilter(active ? null : col.id)}
                          className={cn(
                            "rounded-md border px-2 py-1 text-[11.5px] font-medium transition-colors",
                            active
                              ? "border-[#FAFAFA]/40 bg-[#2A2A2A] text-[#FAFAFA]"
                              : "border-[#262626] bg-[#121212] text-[#A3A3A3] hover:text-[#FAFAFA]",
                          )}
                        >
                          {col.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              <div className="space-y-2">
                <div className="text-[11px] font-semibold tracking-wider text-[#737373] uppercase">
                  {t("toolbar.resourceType")}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {availableTypes.map((type) => {
                    const active = selectedTypes.includes(type.slug);
                    return (
                      <button
                        key={type.slug}
                        type="button"
                        onClick={() => onToggleType(type.slug)}
                        className={cn(
                          "rounded-md border px-2 py-1 text-[11.5px] font-medium transition-colors",
                          active
                            ? "border-[#FAFAFA]/40 bg-[#2A2A2A] text-[#FAFAFA]"
                            : "border-[#262626] bg-[#121212] text-[#A3A3A3] hover:text-[#FAFAFA]",
                        )}
                      >
                        {type.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {tags.length > 0 ? (
                <div className="space-y-2">
                  <div className="text-[11px] font-semibold tracking-wider text-[#737373] uppercase">
                    {t("nav.tags")}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {tags.map((tag) => {
                      const active = selectedTagIds.includes(tag.id);
                      return (
                        <button key={tag.id} type="button" onClick={() => onToggleTag(tag.id)}>
                          <Badge
                            tone={tag.tone}
                            size="sidebar"
                            className={cn(active && "ring-1 ring-current brightness-125")}
                          >
                            {tag.name}
                          </Badge>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}
            </PopoverContent>
          </Popover>

          {/* Primary Off-White CTA (+ Add Resource) */}
          <Button
            onClick={onOpenAddResource}
            disabled={!canWrite}
            title={!canWrite ? t("toolbar.viewerReadOnlyHint") : undefined}
            className="h-8 rounded-lg bg-[#FAFAFA] px-3 text-[12.5px] font-semibold text-[#0A0A0A] hover:bg-[#E5E5E5]"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{t("toolbar.addResource")}</span>
          </Button>

          {/* Far-right minimal utility icons matching reference-dashboard.png cadence */}
          <div className="hidden items-center gap-0.5 sm:flex">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={mode === "demo" ? "Theme and UI state preview" : "Workspace actions"}
                  className="flex h-8 w-8 items-center justify-center rounded-md text-[#A3A3A3] transition-colors hover:bg-[#191919] hover:text-[#FAFAFA]"
                >
                  <Moon className="h-[15px] w-[15px]" />
                </button>
              </DropdownMenuTrigger>
              {mode === "demo" ? (
                <DropdownMenuContent align="end" className="w-48">
                  <DropdownMenuLabel>Theme: Dark Reference</DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel>Preview UI State</DropdownMenuLabel>
                  {(
                    [
                      { mode: "ready", label: "Populated (Default)" },
                      { mode: "loading", label: "Loading Skeletons" },
                      { mode: "empty", label: "Empty State" },
                      { mode: "error", label: "Error State" },
                    ] as const
                  ).map(({ mode: itemMode, label }) => (
                    <DropdownMenuItem
                      key={itemMode}
                      onSelect={() => onUiStateModeChange(itemMode)}
                      className="justify-between"
                    >
                      <span>{label}</span>
                      {uiStateMode === itemMode ? (
                        <Check className="h-3.5 w-3.5 text-[#FAFAFA]" />
                      ) : null}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              ) : (
                <DropdownMenuContent align="end" className="w-52">
                  <DropdownMenuLabel>{t("toolbar.workspaceTools")}</DropdownMenuLabel>
                  <DropdownMenuItem onSelect={() => onOpenImportExport("import")}>
                    <ArrowDownUp className="h-3.5 w-3.5 text-[#8C8C8C]" />
                    <span>{t("nav.importExport")}</span>
                  </DropdownMenuItem>
                  {canWrite ? (
                    <>
                      <DropdownMenuItem onSelect={onOpenCreateCollection}>
                        <FolderPlus className="h-3.5 w-3.5 text-[#8C8C8C]" />
                        <span>{t("nav.newCollection")}</span>
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={onOpenCreateTag}>
                        <Tag className="h-3.5 w-3.5 text-[#8C8C8C]" />
                        <span>{t("nav.manageTags")}</span>
                      </DropdownMenuItem>
                    </>
                  ) : null}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={onOpenCreateWorkspace}>
                    <Building2 className="h-3.5 w-3.5 text-[#8C8C8C]" />
                    <span>{t("nav.newTeamWorkspace")}</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              )}
            </DropdownMenu>

            <button
              type="button"
              aria-label="Sync workspace"
              data-testid="sync-status-button"
              data-sync-status={isRefreshing || syncStatus === "syncing" ? "syncing" : syncStatus}
              title={
                syncStatus === "offline"
                  ? t("sync.offline")
                  : syncStatus === "error"
                    ? t("sync.error")
                    : syncStatus === "conflict"
                      ? t("sync.conflict")
                      : isRefreshing || syncStatus === "syncing"
                        ? t("sync.syncing")
                        : t("sync.synced")
              }
              disabled={isRefreshing}
              onClick={onRefresh}
              className="relative flex h-8 w-8 items-center justify-center rounded-md text-[#A3A3A3] transition-colors hover:bg-[#191919] hover:text-[#FAFAFA] disabled:opacity-50"
            >
              <RefreshCw
                className={cn(
                  "h-[15px] w-[15px]",
                  (isRefreshing || syncStatus === "syncing") && "animate-spin",
                )}
              />
              {mode === "live" && syncStatus !== "synced" ? (
                <span
                  aria-hidden="true"
                  className={cn(
                    "absolute top-1.5 right-1.5 h-1.5 w-1.5 rounded-full",
                    syncStatus === "syncing"
                      ? "bg-[#3B82F6]"
                      : syncStatus === "conflict"
                        ? "bg-[#F59E0B]"
                        : "bg-[#FB7185]",
                  )}
                />
              ) : null}
            </button>

            {mode === "live" && currentUser ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label="Profile menu"
                    className="ml-1 flex h-8 w-8 items-center justify-center rounded-full transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-white/30 focus-visible:outline-none"
                  >
                    <UserAvatar
                      name={currentUser.name}
                      email={currentUser.email}
                      avatarType={currentUser.avatarType}
                      avatarPresetId={currentUser.avatarPresetId}
                      avatarUrl={currentUser.avatarUrl}
                      size="sm"
                    />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-60">
                  <div className="flex items-center gap-2.5 px-2.5 py-2">
                    <UserAvatar
                      name={currentUser.name}
                      email={currentUser.email}
                      avatarType={currentUser.avatarType}
                      avatarPresetId={currentUser.avatarPresetId}
                      avatarUrl={currentUser.avatarUrl}
                      size="md"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13px] font-semibold text-[#FAFAFA]">
                        {currentUser.name || t("nav.authenticatedAccount")}
                      </div>
                      <div className="truncate text-[11.5px] text-[#8C8C8C]">
                        {currentUser.email}
                      </div>
                    </div>
                  </div>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onSelect={() => {
                      window.location.assign("/profile");
                    }}
                  >
                    <User className="h-3.5 w-3.5 text-[#8C8C8C]" />
                    <span>{t("nav.profile")}</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() => {
                      window.location.assign("/settings");
                    }}
                  >
                    <Settings2 className="h-3.5 w-3.5 text-[#8C8C8C]" />
                    <span>{t("nav.settings")}</span>
                  </DropdownMenuItem>
                  {onSignOut ? (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem destructive onSelect={onSignOut}>
                        <LogOut className="h-3.5 w-3.5" />
                        <span>{t("nav.signOut")}</span>
                      </DropdownMenuItem>
                    </>
                  ) : null}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </div>
        </div>
      </div>
    </header>
  );
}
