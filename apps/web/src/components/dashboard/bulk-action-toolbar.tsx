"use client";

import { Button } from "@rv/ui";
import { CheckSquare, Square, Trash2, X } from "lucide-react";
import { useI18n } from "@/i18n";
import type { ResourceSelectionMode } from "./resource-selection";

export interface BulkActionToolbarProps {
  readonly selectedCount: number;
  readonly displayedCount: number;
  readonly totalMatchingCount: number;
  readonly selectionMode: ResourceSelectionMode;
  readonly allDisplayedSelected: boolean;
  readonly isTrashView: boolean;
  readonly isBusy?: boolean;
  readonly canDelete?: boolean;
  readonly onToggleSelectAllDisplayed: () => void;
  readonly onSelectAllMatching: () => void;
  readonly onClearSelection: () => void;
  readonly onDeleteSelected: () => void;
}

export function BulkActionToolbar({
  selectedCount,
  displayedCount,
  totalMatchingCount,
  selectionMode,
  allDisplayedSelected,
  isTrashView,
  isBusy = false,
  canDelete = true,
  onToggleSelectAllDisplayed,
  onSelectAllMatching,
  onClearSelection,
  onDeleteSelected,
}: BulkActionToolbarProps) {
  const { t } = useI18n();

  if (selectedCount <= 0) {
    return null;
  }

  const showSelectAllMatchingPrompt =
    allDisplayedSelected && selectionMode !== "all_matching" && totalMatchingCount > displayedCount;

  return (
    <div
      data-testid="bulk-action-toolbar"
      role="region"
      aria-label={t("bulk.toolbarAriaLabel")}
      className="space-y-2 rounded-xl border border-[#2A2A2A] bg-[#141414] px-3.5 py-2.5 shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <span
            data-testid="bulk-selected-count"
            className="inline-flex items-center rounded-md border border-[#3B82F6]/40 bg-[#172554]/60 px-2.5 py-1 text-[12px] font-semibold text-[#93C5FD] tabular-nums"
          >
            {selectedCount === 1
              ? t("bulk.selectedSingular", { count: selectedCount })
              : t("bulk.selectedPlural", { count: selectedCount })}
          </span>

          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={isBusy}
            onClick={onToggleSelectAllDisplayed}
          >
            {allDisplayedSelected || selectionMode === "all_matching" ? (
              <>
                <Square className="h-3.5 w-3.5" />
                <span>{t("bulk.deselectAll")}</span>
              </>
            ) : (
              <>
                <CheckSquare className="h-3.5 w-3.5" />
                <span>{t("bulk.selectAllPage")}</span>
              </>
            )}
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={isBusy}
            onClick={onClearSelection}
          >
            <X className="h-3.5 w-3.5" />
            <span>{t("bulk.clearSelection")}</span>
          </Button>

          {canDelete ? (
            <Button
              type="button"
              variant="destructive"
              size="sm"
              data-testid="bulk-delete-button"
              disabled={isBusy}
              onClick={onDeleteSelected}
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>
                {isTrashView ? t("bulk.deletePermanentlySelected") : t("bulk.deleteSelected")}
              </span>
            </Button>
          ) : null}
        </div>
      </div>

      {showSelectAllMatchingPrompt ? (
        <div
          data-testid="select-all-matching-banner"
          className="flex flex-wrap items-center justify-between gap-2 border-t border-[#222222] pt-2 text-[12px] text-[#A3A3A3]"
        >
          <span>{t("bulk.pageSelectedNotice", { count: displayedCount })}</span>
          <button
            type="button"
            data-testid="select-all-matching-button"
            disabled={isBusy}
            onClick={onSelectAllMatching}
            className="font-medium text-[#60A5FA] underline-offset-4 hover:underline disabled:opacity-50"
          >
            {t("bulk.selectAllMatching", { count: totalMatchingCount })}
          </button>
        </div>
      ) : selectionMode === "all_matching" ? (
        <div
          data-testid="all-matching-active-banner"
          className="flex flex-wrap items-center justify-between gap-2 border-t border-[#222222] pt-2 text-[12px] text-[#93C5FD]"
        >
          <span>{t("bulk.allMatchingSelectedNotice", { count: selectedCount })}</span>
          <button
            type="button"
            disabled={isBusy}
            onClick={onClearSelection}
            className="font-medium text-[#D4D4D4] underline-offset-4 hover:underline disabled:opacity-50"
          >
            {t("bulk.clearSelection")}
          </button>
        </div>
      ) : null}
    </div>
  );
}
