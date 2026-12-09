"use client";

import {
  Badge,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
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
  Archive,
  ArrowDownUp,
  Bookmark,
  BookOpen,
  Briefcase,
  Building2,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Folder,
  Globe,
  GraduationCap,
  LogIn,
  LogOut,
  MoreHorizontal,
  Palette,
  Pencil,
  Plus,
  Search,
  Settings2,
  Sparkles,
  Star,
  Tag,
  Trash2,
  User,
  Wrench,
  X,
} from "lucide-react";
import { useState, type RefObject } from "react";
import { UserAvatar } from "@/components/profile/user-avatar";
import { useI18n } from "@/i18n";
import {
  type AuthenticatedUserInfo,
  type CollectionIconName,
  type DashboardViewCollection,
  type DashboardViewTag,
  type DashboardViewWorkspace,
  type ViewScope,
} from "./dashboard-types";

export function renderCollectionIcon(icon: CollectionIconName, className = "h-[15px] w-[15px]") {
  switch (icon) {
    case "Palette":
      return <Palette className={className} />;
    case "Code2":
      return <Code2 className={className} />;
    case "Wrench":
      return <Wrench className={className} />;
    case "BookOpen":
      return <BookOpen className={className} />;
    case "Sparkles":
      return <Sparkles className={className} />;
    case "Briefcase":
      return <Briefcase className={className} />;
    case "GraduationCap":
      return <GraduationCap className={className} />;
    default:
      return <Folder className={className} />;
  }
}

export interface DashboardSidebarProps {
  readonly mode: "live" | "demo";
  readonly currentUser?: AuthenticatedUserInfo;
  readonly workspaces: readonly DashboardViewWorkspace[];
  readonly activeWorkspace: DashboardViewWorkspace;
  readonly canWrite: boolean;
  readonly onSelectWorkspace: (workspaceId: string) => void;
  readonly onOpenCreateWorkspace: () => void;
  readonly onOpenImportExport: (tab?: "import" | "export") => void;
  readonly onSignOut: () => void;
  readonly sidebarSearch: string;
  readonly onSidebarSearchChange: (value: string) => void;
  readonly searchInputRef?: RefObject<HTMLInputElement | null>;
  readonly collections: readonly DashboardViewCollection[];
  readonly collectionCounts: ReadonlyMap<string, number>;
  readonly allResourcesCount: number;
  readonly favoritesCount: number;
  readonly archiveCount: number;
  readonly trashCount: number;
  readonly tags: readonly DashboardViewTag[];
  readonly viewScope: ViewScope;
  readonly selectedCollectionId: string | null;
  readonly selectedTagIds: readonly string[];
  readonly onSelectScope: (scope: ViewScope) => void;
  readonly onSelectCollection: (collectionId: string | null) => void;
  readonly onToggleTag: (tagId: string) => void;
  readonly onOpenCreateCollection: () => void;
  readonly onOpenEditCollection: (collection: DashboardViewCollection) => void;
  readonly onDeleteCollection: (collection: DashboardViewCollection) => void;
  readonly onOpenCreateTag: () => void;
  readonly onNavigateComplete?: () => void;
  readonly onCloseDrawer?: () => void;
}

export function DashboardSidebar({
  mode,
  currentUser,
  workspaces,
  activeWorkspace,
  canWrite,
  onSelectWorkspace,
  onOpenCreateWorkspace,
  onOpenImportExport,
  onSignOut,
  sidebarSearch,
  onSidebarSearchChange,
  searchInputRef,
  collections,
  collectionCounts,
  allResourcesCount,
  favoritesCount,
  archiveCount,
  trashCount,
  tags,
  viewScope,
  selectedCollectionId,
  selectedTagIds,
  onSelectScope,
  onSelectCollection,
  onToggleTag,
  onOpenCreateCollection,
  onOpenEditCollection,
  onDeleteCollection,
  onOpenCreateTag,
  onNavigateComplete,
  onCloseDrawer,
}: DashboardSidebarProps) {
  const [collectionsOpen, setCollectionsOpen] = useState(true);
  const { t } = useI18n();
  const [tagsOpen, setTagsOpen] = useState(true);

  const isAllActive = viewScope === "all" && selectedCollectionId === null;

  return (
    <div className="flex h-full flex-col bg-[#171717] px-3 py-3 text-[#D4D4D4] select-none">
      {/* Header Row: Workspace Selector + User Avatar */}
      <div className="mb-3 flex h-9 items-center justify-between gap-2 px-0.5">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label="Switch workspace"
              className="flex min-w-0 items-center gap-2.5 rounded-lg px-1 py-1 text-left transition-colors hover:bg-[#222222] focus-visible:ring-2 focus-visible:ring-white/30 focus-visible:outline-none"
            >
              <span
                aria-hidden="true"
                className="h-[26px] w-[26px] shrink-0 rounded-full bg-gradient-to-br from-[#6366F1] via-[#9333EA] to-[#DDD6FE] shadow-inner"
              />
              <span className="truncate text-[13.5px] font-semibold text-[#FAFAFA]">
                {activeWorkspace.name}
              </span>
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#737373]" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-60">
            <DropdownMenuLabel>{t("nav.workspaces")}</DropdownMenuLabel>
            {workspaces.map((ws) => (
              <DropdownMenuItem
                key={ws.id}
                onSelect={() => {
                  onSelectWorkspace(ws.id);
                  onNavigateComplete?.();
                }}
                className="justify-between"
              >
                <span className="truncate">{ws.name}</span>
                {ws.id === activeWorkspace.id ? (
                  <Check className="h-3.5 w-3.5 shrink-0 text-[#FAFAFA]" />
                ) : (
                  <span className="shrink-0 text-[11px] text-[#737373] capitalize">{ws.type}</span>
                )}
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => {
                onOpenCreateWorkspace();
                onNavigateComplete?.();
              }}
            >
              <Building2 className="h-3.5 w-3.5 text-[#8C8C8C]" />
              <span>{t("nav.createTeamWorkspace")}</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <div className="flex shrink-0 items-center gap-1.5">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label="Account menu"
                className="rounded-full transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-white/30 focus-visible:outline-none"
              >
                <UserAvatar
                  name={currentUser?.name}
                  email={currentUser?.email}
                  avatarType={currentUser?.avatarType}
                  avatarPresetId={currentUser?.avatarPresetId}
                  avatarUrl={currentUser?.avatarUrl}
                  size="sm"
                />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-60">
              <div className="flex items-center gap-2.5 px-2.5 py-2">
                <UserAvatar
                  name={mode === "live" ? currentUser?.name : "Demo"}
                  email={mode === "live" ? currentUser?.email : "demo@resourcevault.local"}
                  avatarType={mode === "live" ? currentUser?.avatarType : "none"}
                  avatarPresetId={mode === "live" ? currentUser?.avatarPresetId : null}
                  avatarUrl={mode === "live" ? currentUser?.avatarUrl : null}
                  size="md"
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-semibold text-[#FAFAFA]">
                    {mode === "live"
                      ? currentUser?.name || t("nav.authenticatedAccount")
                      : t("nav.demoPreviewAccount")}
                  </div>
                  <div className="truncate text-[11.5px] text-[#8C8C8C]">
                    {mode === "live" ? currentUser?.email : "demo@resourcevault.local"}
                  </div>
                </div>
              </div>
              <DropdownMenuSeparator />
              {mode === "live" ? (
                <>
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
                  <DropdownMenuSeparator />
                </>
              ) : null}
              <DropdownMenuItem
                onSelect={() => {
                  onOpenImportExport("import");
                  onNavigateComplete?.();
                }}
              >
                <ArrowDownUp className="h-3.5 w-3.5 text-[#8C8C8C]" />
                <span>{t("nav.importExport")}</span>
              </DropdownMenuItem>
              {canWrite ? (
                <DropdownMenuItem
                  onSelect={() => {
                    onOpenCreateTag();
                    onNavigateComplete?.();
                  }}
                >
                  <Tag className="h-3.5 w-3.5 text-[#8C8C8C]" />
                  <span>{t("nav.manageTags")}</span>
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem
                onSelect={() => {
                  onOpenCreateWorkspace();
                  onNavigateComplete?.();
                }}
              >
                <Building2 className="h-3.5 w-3.5 text-[#8C8C8C]" />
                <span>{t("nav.newTeamWorkspace")}</span>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              {mode === "live" ? (
                <DropdownMenuItem destructive onSelect={onSignOut}>
                  <LogOut className="h-3.5 w-3.5" />
                  <span>{t("nav.signOut")}</span>
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem
                  onSelect={() => {
                    window.location.assign("/sign-in");
                  }}
                >
                  <LogIn className="h-3.5 w-3.5 text-[#8C8C8C]" />
                  <span>{t("nav.signInLive")}</span>
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>

          {onCloseDrawer ? (
            <button
              type="button"
              aria-label="Close navigation menu"
              onClick={onCloseDrawer}
              className="flex h-7 w-7 items-center justify-center rounded-md text-[#8C8C8C] transition-colors hover:bg-[#222222] hover:text-[#FAFAFA]"
            >
              <X className="h-4 w-4" />
            </button>
          ) : null}
        </div>
      </div>

      {/* Sidebar Quick Search Input */}
      <div className="relative mb-4">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[#737373]" />
        <input
          ref={searchInputRef}
          type="search"
          value={sidebarSearch}
          onChange={(e) => onSidebarSearchChange(e.target.value)}
          placeholder={t("nav.searchResourcesPlaceholder")}
          aria-label="Sidebar search resources"
          className="h-[34px] w-full rounded-lg border border-[#2B2B2B] bg-[#1F1F1F] pr-10 pl-8 text-[12.5px] text-[#FAFAFA] transition-colors placeholder:text-[#737373] focus-visible:border-[#404040] focus-visible:ring-2 focus-visible:ring-white/15 focus-visible:outline-none"
        />
        <kbd className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 font-mono text-[10.5px] text-[#737373]">
          ⌘K
        </kbd>
      </div>

      {/* Scrollable Navigation Body */}
      <nav
        aria-label="Primary sidebar navigation"
        className="flex-1 space-y-4 overflow-y-auto pr-0.5"
      >
        {/* COLLECTIONS */}
        <Collapsible open={collectionsOpen} onOpenChange={setCollectionsOpen}>
          <div className="mb-1.5 flex items-center justify-between px-1">
            <CollapsibleTrigger asChild>
              <button
                type="button"
                className="flex items-center gap-1.5 text-[10.5px] font-semibold tracking-[0.06em] text-[#737373] uppercase transition-colors hover:text-[#A3A3A3]"
              >
                {collectionsOpen ? (
                  <ChevronDown className="h-3 w-3" />
                ) : (
                  <ChevronRight className="h-3 w-3" />
                )}
                <span>{t("nav.collections")}</span>
              </button>
            </CollapsibleTrigger>
            {canWrite ? (
              <button
                type="button"
                aria-label="New collection"
                onClick={onOpenCreateCollection}
                className="flex h-5 w-5 items-center justify-center rounded text-[#737373] transition-colors hover:bg-[#262626] hover:text-[#FAFAFA]"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </div>

          <CollapsibleContent className="space-y-0.5">
            <button
              type="button"
              onClick={() => {
                onSelectScope("all");
                onSelectCollection(null);
                onNavigateComplete?.();
              }}
              aria-current={isAllActive ? "page" : undefined}
              className={cn(
                "flex h-[34px] w-full items-center justify-between rounded-lg px-2.5 text-[13px] font-medium transition-colors",
                isAllActive
                  ? "bg-[#262626] text-[#FAFAFA]"
                  : "text-[#D4D4D4] hover:bg-[#202020] hover:text-[#FAFAFA]",
              )}
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <Bookmark
                  className={cn(
                    "h-[15px] w-[15px] shrink-0",
                    isAllActive ? "text-[#FAFAFA]" : "text-[#A3A3A3]",
                  )}
                />
                <span className="truncate">{t("nav.allResources")}</span>
              </span>
              <span className="flex shrink-0 items-center gap-1 text-[12px] text-[#8C8C8C] tabular-nums">
                {allResourcesCount}
                {isAllActive ? <ChevronRight className="h-3.5 w-3.5 text-[#737373]" /> : null}
              </span>
            </button>

            {collections.map((col) => {
              const active = viewScope === "all" && selectedCollectionId === col.id;
              const count = col.resourceCount ?? collectionCounts.get(col.id) ?? 0;
              return (
                <div
                  key={col.id}
                  className={cn(
                    "group relative flex h-[34px] w-full items-center rounded-lg transition-colors",
                    active
                      ? "bg-[#262626] text-[#FAFAFA]"
                      : "text-[#D4D4D4] hover:bg-[#202020] hover:text-[#FAFAFA]",
                  )}
                >
                  <button
                    type="button"
                    onClick={() => {
                      onSelectScope("all");
                      onSelectCollection(col.id);
                      onNavigateComplete?.();
                    }}
                    aria-current={active ? "page" : undefined}
                    className="flex h-full min-w-0 flex-1 items-center justify-between px-2.5 text-[13px] font-medium focus-visible:outline-none"
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <span className={active ? "text-[#FAFAFA]" : "text-[#A3A3A3]"}>
                        {renderCollectionIcon(col.icon)}
                      </span>
                      <span className="truncate">{col.name}</span>
                    </span>
                    <span
                      className={cn(
                        "flex shrink-0 items-center gap-1 text-[12px] text-[#737373] tabular-nums transition-opacity",
                        canWrite && "group-hover:opacity-0",
                      )}
                    >
                      {count}
                      {active ? <ChevronRight className="h-3.5 w-3.5 text-[#737373]" /> : null}
                    </span>
                  </button>

                  {canWrite ? (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          aria-label={`Actions for collection ${col.name}`}
                          className={cn(
                            "absolute right-1.5 flex h-6 w-6 items-center justify-center rounded-md text-[#8C8C8C] opacity-0 transition-opacity hover:bg-[#303030] hover:text-[#FAFAFA] focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100",
                            active ? "bg-[#262626]" : "bg-[#202020]",
                          )}
                        >
                          <MoreHorizontal className="h-3.5 w-3.5" />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-44">
                        <DropdownMenuItem onSelect={() => onOpenEditCollection(col)}>
                          <Pencil className="h-3.5 w-3.5 text-[#8C8C8C]" />
                          <span>{t("nav.renameEdit")}</span>
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem destructive onSelect={() => onDeleteCollection(col)}>
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>{t("nav.deleteCollection")}</span>
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : null}
                </div>
              );
            })}
          </CollapsibleContent>
        </Collapsible>

        {/* TAGS */}
        <Collapsible open={tagsOpen} onOpenChange={setTagsOpen}>
          <div className="mb-2 flex items-center justify-between px-1">
            <CollapsibleTrigger asChild>
              <button
                type="button"
                className="flex items-center gap-1.5 text-[10.5px] font-semibold tracking-[0.06em] text-[#737373] uppercase transition-colors hover:text-[#A3A3A3]"
              >
                {tagsOpen ? (
                  <ChevronDown className="h-3 w-3" />
                ) : (
                  <ChevronRight className="h-3 w-3" />
                )}
                <span>{t("nav.tags")}</span>
              </button>
            </CollapsibleTrigger>
            {canWrite ? (
              <button
                type="button"
                aria-label="New tag"
                onClick={onOpenCreateTag}
                className="flex h-5 w-5 items-center justify-center rounded text-[#737373] transition-colors hover:bg-[#262626] hover:text-[#FAFAFA]"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </div>

          <CollapsibleContent>
            {tags.length > 0 ? (
              <div className="flex flex-wrap gap-1.5 px-1">
                {tags.map((tag) => {
                  const selected = selectedTagIds.includes(tag.id);
                  return (
                    <button
                      key={tag.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => {
                        onToggleTag(tag.id);
                        onNavigateComplete?.();
                      }}
                      className="focus-visible:outline-none"
                    >
                      <Badge
                        tone={tag.tone}
                        size="sidebar"
                        className={cn(
                          "cursor-pointer transition-all hover:brightness-115",
                          selected && "ring-1 ring-current brightness-125",
                        )}
                      >
                        <Tag className="h-[11px] w-[11px] shrink-0" />
                        <span>{tag.name}</span>
                      </Badge>
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="px-1 text-[11.5px] text-[#737373]">{t("nav.noTagsYet")}</p>
            )}
          </CollapsibleContent>
        </Collapsible>

        {/* LIFECYCLE VIEWS: Favorites, Archive, Trash */}
        <div className="space-y-0.5 pt-1">
          {(
            [
              {
                scope: "favorites" as const,
                label: t("nav.favorites"),
                icon: Star,
                count: favoritesCount,
              },
              {
                scope: "archive" as const,
                label: t("nav.archive"),
                icon: Archive,
                count: archiveCount,
              },
              { scope: "trash" as const, label: t("nav.trash"), icon: Trash2, count: trashCount },
            ] as const
          ).map(({ scope, label, icon: Icon, count }) => {
            const active = viewScope === scope;
            return (
              <button
                key={scope}
                type="button"
                onClick={() => {
                  onSelectScope(scope);
                  onSelectCollection(null);
                  onNavigateComplete?.();
                }}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex h-[34px] w-full items-center justify-between rounded-lg px-2.5 text-[13px] font-medium transition-colors",
                  active
                    ? "bg-[#262626] text-[#FAFAFA]"
                    : "text-[#D4D4D4] hover:bg-[#202020] hover:text-[#FAFAFA]",
                )}
              >
                <span className="flex items-center gap-2.5">
                  <Icon
                    className={cn(
                      "h-[15px] w-[15px]",
                      active ? "text-[#FAFAFA]" : "text-[#A3A3A3]",
                    )}
                  />
                  <span>{label}</span>
                </span>
                {count > 0 && active ? (
                  <span className="text-[12px] text-[#8C8C8C] tabular-nums">{count}</span>
                ) : null}
              </button>
            );
          })}
        </div>
      </nav>

      {/* Bottom Footer Pill */}
      <div className="mt-3 pt-2">
        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label="Workspace info and data tools"
              className="flex h-9 w-full items-center justify-center gap-2 rounded-lg border border-[#242424] bg-[#0E0E0E] px-3 text-[12.5px] font-medium text-[#E5E5E5] transition-colors hover:border-[#363636] hover:text-[#FAFAFA] focus-visible:ring-2 focus-visible:ring-white/30 focus-visible:outline-none"
            >
              <Globe className="h-3.5 w-3.5 text-[#A3A3A3]" />
              <span className="truncate">{activeWorkspace.hostLabel}</span>
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" side="top" className="w-64 space-y-2.5 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="truncate text-[12.5px] font-semibold text-[#FAFAFA]">
                {activeWorkspace.name}
              </div>
              <Badge tone="neutral" size="card" className="capitalize">
                {activeWorkspace.role}
              </Badge>
            </div>
            <p className="text-[12px] leading-relaxed text-[#8C8C8C]">
              {mode === "live"
                ? t("nav.workspaceLiveDescription")
                : t("nav.workspaceDemoDescription")}
            </p>
            {mode === "live" ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="w-full justify-center"
                onClick={() => {
                  window.location.assign("/settings");
                }}
              >
                <Settings2 className="h-3.5 w-3.5" />
                <span>{t("nav.settings")}</span>
              </Button>
            ) : null}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="w-full justify-center"
              onClick={() => {
                onOpenImportExport("import");
                onNavigateComplete?.();
              }}
            >
              <ArrowDownUp className="h-3.5 w-3.5" />
              <span>{t("nav.importExport")}</span>
            </Button>
            <div className="flex items-center justify-between rounded-md border border-[#242424] bg-[#0E0E0E] px-2.5 py-1.5 text-[11.5px] text-[#A3A3A3]">
              <span>{t("app.license")}</span>
              <span className="font-mono text-[#FAFAFA]">AGPL-3.0</span>
            </div>
          </PopoverContent>
        </Popover>
      </div>
    </div>
  );
}
