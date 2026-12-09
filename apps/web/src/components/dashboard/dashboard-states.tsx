"use client";

import { Button, Skeleton } from "@rv/ui";
import {
  AlertTriangle,
  Archive,
  Bookmark,
  CheckCircle2,
  Plus,
  RotateCcw,
  SearchX,
  Star,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useI18n } from "@/i18n";
import type { ViewScope } from "./dashboard-types";

export function DashboardLoadingSkeleton() {
  const { t } = useI18n();
  return (
    <div aria-busy="true" aria-label={t("state.loadingResources")} className="space-y-6">
      <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, idx) => (
          <div
            key={idx}
            className="flex items-center gap-3.5 rounded-xl border border-[#222222] bg-[#141414] px-4 py-3.5"
          >
            <Skeleton className="h-10 w-10 rounded-lg" />
            <div className="flex-1 space-y-2">
              <Skeleton className="h-5 w-12" />
              <Skeleton className="h-3 w-24" />
            </div>
          </div>
        ))}
      </div>

      <div className="space-y-1.5">
        <Skeleton className="h-5 w-36" />
        <Skeleton className="h-3.5 w-20" />
      </div>

      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {Array.from({ length: 8 }).map((_, idx) => (
          <div
            key={idx}
            className="overflow-hidden rounded-xl border border-[#232323] bg-[#141414]"
          >
            <div className="flex h-[124px] items-center justify-center bg-[#212121]">
              <Skeleton className="h-[46px] w-[46px] rounded-[10px] bg-[#2D2D2D]" />
            </div>
            <div className="space-y-2.5 p-4">
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-3 w-full" />
              <Skeleton className="h-3 w-5/6" />
              <div className="flex gap-1.5 pt-2">
                <Skeleton className="h-4 w-12 rounded-[4px]" />
                <Skeleton className="h-4 w-16 rounded-[4px]" />
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

interface DashboardEmptyStateProps {
  readonly viewScope: ViewScope;
  readonly hasActiveFilters: boolean;
  readonly canWrite?: boolean;
  readonly onResetFilters: () => void;
  readonly onAddResource: () => void;
  readonly onOpenImport?: () => void;
}

export function DashboardEmptyState({
  viewScope,
  hasActiveFilters,
  canWrite = true,
  onResetFilters,
  onAddResource,
  onOpenImport,
}: DashboardEmptyStateProps) {
  const { t } = useI18n();
  const config = (() => {
    if (hasActiveFilters) {
      return {
        icon: <SearchX className="h-6 w-6 text-[#8C8C8C]" />,
        title: t("state.noMatchesTitle"),
        description: t("state.noMatchesDescription"),
        actionLabel: t("state.clearFilters"),
        onAction: onResetFilters,
      };
    }
    if (viewScope === "favorites") {
      return {
        icon: <Star className="h-6 w-6 text-[#F59E0B]" />,
        title: t("state.noFavoritesTitle"),
        description: t("state.noFavoritesDescription"),
        actionLabel: t("state.browseAll"),
        onAction: onResetFilters,
      };
    }
    if (viewScope === "archive") {
      return {
        icon: <Archive className="h-6 w-6 text-[#8C8C8C]" />,
        title: t("state.archiveEmptyTitle"),
        description: t("state.archiveEmptyDescription"),
        actionLabel: t("state.browseAll"),
        onAction: onResetFilters,
      };
    }
    if (viewScope === "trash") {
      return {
        icon: <Trash2 className="h-6 w-6 text-[#8C8C8C]" />,
        title: t("state.trashEmptyTitle"),
        description: t("state.trashEmptyDescription"),
        actionLabel: t("state.backToResources"),
        onAction: onResetFilters,
      };
    }
    return {
      icon: <Bookmark className="h-6 w-6 text-[#60A5FA]" />,
      title: t("state.vaultEmptyTitle"),
      description: t("state.vaultEmptyDescription"),
      actionLabel: t("toolbar.addResource"),
      onAction: onAddResource,
    };
  })();

  const isEmptyVault = !hasActiveFilters && viewScope === "all";

  return (
    <div
      role="status"
      className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[#2A2A2A] bg-[#111111] px-6 py-16 text-center"
    >
      <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-[#262626] bg-[#181818]">
        {config.icon}
      </div>
      <h3 className="mt-4 text-[15px] font-semibold text-[#FAFAFA]">{config.title}</h3>
      <p className="mt-1.5 max-w-sm text-[13px] leading-relaxed text-[#8C8C8C]">
        {config.description}
      </p>
      <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
        <Button
          onClick={config.onAction}
          disabled={isEmptyVault && !canWrite}
          variant={isEmptyVault ? "default" : "secondary"}
        >
          {isEmptyVault ? <Plus className="h-3.5 w-3.5" /> : null}
          {config.actionLabel}
        </Button>
        {isEmptyVault && onOpenImport && canWrite ? (
          <Button variant="secondary" onClick={onOpenImport}>
            <Upload className="h-3.5 w-3.5" />
            {t("importExport.tabImport")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

interface DashboardErrorStateProps {
  readonly message: string;
  readonly onRetry: () => void;
}

export function DashboardErrorState({ message, onRetry }: DashboardErrorStateProps) {
  const { t } = useI18n();
  return (
    <div
      role="alert"
      className="flex flex-col items-center justify-center rounded-xl border border-[#FB7185]/30 bg-[#1B1114] px-6 py-14 text-center"
    >
      <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-[#FB7185]/30 bg-[#32161E] text-[#FB7185]">
        <AlertTriangle className="h-5 w-5" />
      </div>
      <h3 className="mt-4 text-[15px] font-semibold text-[#FAFAFA]">{t("state.errorTitle")}</h3>
      <p className="mt-1.5 max-w-md text-[13px] leading-relaxed text-[#D4D4D4]">{message}</p>
      <Button variant="secondary" onClick={onRetry} className="mt-5">
        <RotateCcw className="h-3.5 w-3.5" />
        {t("state.retry")}
      </Button>
    </div>
  );
}

export interface ToastNotice {
  readonly id: string;
  readonly message: string;
  readonly variant?: "success" | "error";
  readonly undoLabel?: string;
  readonly onUndo?: () => void;
}

interface ToastViewportProps {
  readonly toasts: readonly ToastNotice[];
  readonly onDismiss: (id: string) => void;
}

export function ToastViewport({ toasts, onDismiss }: ToastViewportProps) {
  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="fixed right-4 bottom-4 z-50 flex w-[calc(100%-2rem)] max-w-sm flex-col gap-2"
    >
      {toasts.map((toast) => {
        const isError = toast.variant === "error";
        return (
          <div
            key={toast.id}
            role={isError ? "alert" : "status"}
            className={
              isError
                ? "flex items-center justify-between gap-3 rounded-xl border border-[#FB7185]/35 bg-[#231217] px-3.5 py-2.5 text-[13px] text-[#FECDD3] shadow-2xl"
                : "flex items-center justify-between gap-3 rounded-xl border border-[#2C2C2C] bg-[#171717] px-3.5 py-2.5 text-[13px] text-[#FAFAFA] shadow-2xl"
            }
          >
            <div className="flex min-w-0 items-center gap-2">
              {isError ? (
                <AlertTriangle className="h-4 w-4 shrink-0 text-[#FB7185]" />
              ) : (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-[#34D399]" />
              )}
              <span className="truncate">{toast.message}</span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {toast.onUndo ? (
                <button
                  type="button"
                  onClick={() => {
                    toast.onUndo?.();
                    onDismiss(toast.id);
                  }}
                  className="rounded-md bg-[#262626] px-2 py-1 text-[11.5px] font-medium text-[#FAFAFA] transition-colors hover:bg-[#333333]"
                >
                  {toast.undoLabel ?? "Undo"}
                </button>
              ) : null}
              <button
                type="button"
                aria-label="Dismiss notification"
                onClick={() => onDismiss(toast.id)}
                className="flex h-6 w-6 items-center justify-center rounded-md text-[#8C8C8C] transition-colors hover:bg-[#242424] hover:text-[#FAFAFA]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
