"use client";

import { Badge } from "@rv/ui";
import { Check, Heart } from "lucide-react";
import type { DashboardViewResource, DashboardViewTag } from "./dashboard-types";
import { ResourceOverflowMenu, type ResourceActionHandlers } from "./resource-card";
import { ResourceEmblem } from "./resource-emblem";

interface ResourceListRowProps extends ResourceActionHandlers {
  readonly resource: DashboardViewResource;
  readonly tagMap: ReadonlyMap<string, DashboardViewTag>;
  readonly onTagClick?: (tagId: string) => void;
  readonly isSelected?: boolean;
  readonly selectionActive?: boolean;
  readonly onToggleSelect?: (resourceId: string) => void;
}

export function ResourceListRow({
  resource,
  tagMap,
  onTagClick,
  isSelected = false,
  selectionActive = false,
  onToggleSelect,
  ...handlers
}: ResourceListRowProps) {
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
      data-testid="resource-list-row"
      data-selected={isSelected ? "true" : "false"}
      onClick={() => handlers.onSelect(resource)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          handlers.onSelect(resource);
        }
      }}
      tabIndex={0}
      className={`group flex cursor-pointer items-center gap-3.5 rounded-xl border bg-[#141414] px-4 py-3 transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-white/30 focus-visible:outline-none ${
        isSelected
          ? "border-[#3B82F6]/70 ring-1 ring-[#3B82F6]/30"
          : "border-[#232323] hover:border-[#363636]"
      }`}
    >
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
          className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition-colors focus-visible:ring-2 focus-visible:ring-white/40 focus-visible:outline-none ${
            isSelected
              ? "border-[#3B82F6] bg-[#2563EB] text-white"
              : selectionActive
                ? "border-white/25 bg-[#0E0E0E] text-transparent hover:border-white/45"
                : "border-[#363636] bg-[#0E0E0E] text-transparent hover:border-white/40"
          }`}
        >
          <Check className="h-3.5 w-3.5 stroke-[2.5]" />
        </button>
      ) : null}

      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-[#212121]">
        <ResourceEmblem
          emblemKey={resource.emblemKey}
          resourceType={resource.resourceType}
          size="list"
        />
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <h3 className="truncate text-[14.5px] font-semibold text-[#FAFAFA]">{resource.title}</h3>
          <span className="hidden shrink-0 text-[11.5px] text-[#737373] sm:inline">
            {resource.domain ?? resource.resourceTypeLabel}
          </span>
        </div>
        <p className="mt-0.5 truncate text-[12.5px] text-[#8C8C8C]">{displayDescription}</p>
      </div>

      <div className="hidden shrink-0 items-center gap-1.5 md:flex">
        {resolvedTags.slice(0, 3).map((tag) => (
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
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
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
            className="flex h-[26px] w-[26px] items-center justify-center rounded-md border border-white/10 bg-[#0E0E0E]/85 transition-colors hover:bg-[#1C1C1C]"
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
    </article>
  );
}
