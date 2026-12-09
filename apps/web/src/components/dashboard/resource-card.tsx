"use client";

import {
  Badge,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@rv/ui";
import {
  Archive,
  ArchiveRestore,
  Check,
  ExternalLink,
  Eye,
  Heart,
  MoreHorizontal,
  Pencil,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { useI18n } from "@/i18n";
import {
  isSafeHttpUrl,
  type DashboardViewResource,
  type DashboardViewTag,
} from "./dashboard-types";
import { ResourceEmblem } from "./resource-emblem";

export interface ResourceActionHandlers {
  readonly canWrite?: boolean;
  readonly onSelect: (resource: DashboardViewResource) => void;
  readonly onEdit: (resource: DashboardViewResource) => void;
  readonly onToggleFavorite: (resourceId: string) => void;
  readonly onToggleArchive: (resourceId: string) => void;
  readonly onMoveToTrash: (resourceId: string) => void;
  readonly onRestoreFromTrash: (resourceId: string) => void;
  readonly onDeletePermanently: (resourceId: string) => void;
}

interface ResourceOverflowMenuProps extends ResourceActionHandlers {
  readonly resource: DashboardViewResource;
}

export function ResourceOverflowMenu({
  resource,
  canWrite = true,
  onSelect,
  onEdit,
  onToggleFavorite,
  onToggleArchive,
  onMoveToTrash,
  onRestoreFromTrash,
  onDeletePermanently,
}: ResourceOverflowMenuProps) {
  const { t } = useI18n();
  const safeUrl = isSafeHttpUrl(resource.url) ? resource.url : null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`More actions for ${resource.title}`}
          onClick={(e) => e.stopPropagation()}
          className="flex h-[26px] w-[26px] items-center justify-center rounded-md border border-white/10 bg-[#0E0E0E]/85 text-[#D4D4D4] transition-colors hover:bg-[#1C1C1C] hover:text-[#FAFAFA] focus-visible:ring-2 focus-visible:ring-white/40 focus-visible:outline-none"
        >
          <MoreHorizontal className="h-3.5 w-3.5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
        {safeUrl ? (
          <DropdownMenuItem asChild>
            <a href={safeUrl} target="_blank" rel="noopener noreferrer">
              <ExternalLink className="h-3.5 w-3.5 text-[#8C8C8C]" />
              {t("resource.openLink")}
            </a>
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem onSelect={() => onSelect(resource)}>
          <Eye className="h-3.5 w-3.5 text-[#8C8C8C]" />
          {t("resource.viewDetails")}
        </DropdownMenuItem>
        {canWrite && !resource.isTrashed ? (
          <>
            <DropdownMenuItem onSelect={() => onEdit(resource)}>
              <Pencil className="h-3.5 w-3.5 text-[#8C8C8C]" />
              {t("resource.editResource")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onToggleFavorite(resource.id)}>
              <Heart
                className={
                  resource.isFavorite
                    ? "h-3.5 w-3.5 fill-[#F42C37] text-[#F42C37]"
                    : "h-3.5 w-3.5 text-[#8C8C8C]"
                }
              />
              {resource.isFavorite ? t("resource.removeFavorite") : t("resource.addToFavorites")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onToggleArchive(resource.id)}>
              {resource.isArchived ? (
                <>
                  <ArchiveRestore className="h-3.5 w-3.5 text-[#8C8C8C]" />
                  {t("resource.unarchive")}
                </>
              ) : (
                <>
                  <Archive className="h-3.5 w-3.5 text-[#8C8C8C]" />
                  {t("resource.archive")}
                </>
              )}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem destructive onSelect={() => onMoveToTrash(resource.id)}>
              <Trash2 className="h-3.5 w-3.5" />
              {t("resource.moveToTrash")}
            </DropdownMenuItem>
          </>
        ) : canWrite && resource.isTrashed ? (
          <>
            <DropdownMenuItem onSelect={() => onRestoreFromTrash(resource.id)}>
              <RotateCcw className="h-3.5 w-3.5 text-[#34D399]" />
              {t("resource.restoreResource")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem destructive onSelect={() => onDeletePermanently(resource.id)}>
              <Trash2 className="h-3.5 w-3.5" />
              {t("resource.deletePermanently")}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface ResourceCardProps extends ResourceActionHandlers {
  readonly resource: DashboardViewResource;
  readonly tagMap: ReadonlyMap<string, DashboardViewTag>;
  readonly onTagClick?: (tagId: string) => void;
  readonly isSelected?: boolean;
  readonly selectionActive?: boolean;
  readonly onToggleSelect?: (resourceId: string) => void;
}

export function ResourceCard({
  resource,
  tagMap,
  onTagClick,
  isSelected = false,
  selectionActive = false,
  onToggleSelect,
  ...handlers
}: ResourceCardProps) {
  const resolvedTags: readonly DashboardViewTag[] =
    resource.resolvedTags && resource.resolvedTags.length > 0
      ? resource.resolvedTags
      : resource.tagIds
          .map((id) => tagMap.get(id))
          .filter((tag): tag is DashboardViewTag => Boolean(tag));

  const displayDescription = resource.description || resource.domain || resource.resourceTypeLabel;

  const showCheckbox = handlers.canWrite !== false && Boolean(onToggleSelect);

  return (
    <article
      data-testid="resource-card"
      data-selected={isSelected ? "true" : "false"}
      onClick={() => handlers.onSelect(resource)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          handlers.onSelect(resource);
        }
      }}
      tabIndex={0}
      className={`group flex cursor-pointer flex-col overflow-hidden rounded-xl border bg-[#141414] transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-white/30 focus-visible:outline-none ${
        isSelected
          ? "border-[#3B82F6]/70 ring-1 ring-[#3B82F6]/30"
          : "border-[#232323] hover:border-[#363636]"
      }`}
    >
      {/* Upper Preview Zone (#212121) matching reference-dashboard.png */}
      <div className="relative flex h-[124px] items-center justify-center bg-[#212121]">
        {showCheckbox ? (
          <button
            type="button"
            role="checkbox"
            aria-checked={isSelected}
            aria-label={isSelected ? `Deselect ${resource.title}` : `Select ${resource.title}`}
            data-testid="resource-select-checkbox"
            onClick={(e) => {
              e.stopPropagation();
              onToggleSelect?.(resource.id);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.stopPropagation();
              }
            }}
            className={`absolute top-2.5 left-2.5 flex h-[26px] w-[26px] items-center justify-center rounded-md border transition-all focus-visible:ring-2 focus-visible:ring-white/40 focus-visible:outline-none ${
              isSelected
                ? "border-[#3B82F6] bg-[#2563EB] text-white opacity-100"
                : selectionActive
                  ? "border-white/20 bg-[#0E0E0E]/85 text-transparent opacity-100 hover:border-white/40 hover:bg-[#1C1C1C]"
                  : "border-white/15 bg-[#0E0E0E]/85 text-transparent opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 hover:border-white/35 hover:bg-[#1C1C1C] focus-visible:opacity-100"
            }`}
          >
            <Check className="h-3.5 w-3.5 stroke-[2.5]" />
          </button>
        ) : null}

        <ResourceEmblem emblemKey={resource.emblemKey} resourceType={resource.resourceType} />

        {/* Floating Top-Right Heart & Overflow Menu */}
        <div className="absolute top-2.5 right-2.5 flex items-center gap-1.5">
          {!resource.isTrashed && handlers.canWrite !== false ? (
            <button
              type="button"
              aria-label={
                resource.isFavorite
                  ? `Remove ${resource.title} from favorites`
                  : `Add ${resource.title} to favorites`
              }
              aria-pressed={resource.isFavorite}
              onClick={(e) => {
                e.stopPropagation();
                handlers.onToggleFavorite(resource.id);
              }}
              className="flex h-[26px] w-[26px] items-center justify-center rounded-md border border-white/10 bg-[#0E0E0E]/85 transition-colors hover:bg-[#1C1C1C] focus-visible:ring-2 focus-visible:ring-white/40 focus-visible:outline-none"
            >
              <Heart
                className={
                  resource.isFavorite
                    ? "h-3.5 w-3.5 fill-[#F42C37] text-[#F42C37]"
                    : "h-3.5 w-3.5 text-[#E5E5E5]"
                }
              />
            </button>
          ) : null}

          <ResourceOverflowMenu resource={resource} {...handlers} />
        </div>
      </div>

      {/* Lower Metadata Zone (#141414) */}
      <div className="flex flex-1 flex-col bg-[#141414] p-4">
        <h3 className="line-clamp-1 text-[14.5px] leading-snug font-semibold text-[#FAFAFA]">
          {resource.title}
        </h3>
        <p className="mt-1.5 line-clamp-2 min-h-[2.9em] text-[12.5px] leading-[1.45] text-[#8C8C8C]">
          {displayDescription}
        </p>

        <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-3.5">
          {resolvedTags.slice(0, 4).map((tag) => (
            <Badge
              key={tag.id}
              tone={tag.tone}
              size="card"
              onClick={
                onTagClick
                  ? (e) => {
                      e.stopPropagation();
                      onTagClick(tag.id);
                    }
                  : undefined
              }
              className={onTagClick ? "cursor-pointer hover:brightness-110" : undefined}
            >
              {tag.name}
            </Badge>
          ))}
          {resolvedTags.length > 4 ? (
            <Badge tone="neutral" size="card">
              +{resolvedTags.length - 4}
            </Badge>
          ) : null}
        </div>
      </div>
    </article>
  );
}
