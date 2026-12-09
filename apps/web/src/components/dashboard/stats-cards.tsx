"use client";

import { Bookmark, Folder, Star, Tag } from "lucide-react";
import { useI18n } from "@/i18n";

export interface StatsCardsProps {
  readonly totalResources: number;
  readonly favoritesCount: number;
  readonly collectionsCount: number;
  readonly tagsCount: number;
  readonly onSelectAll: () => void;
  readonly onSelectFavorites: () => void;
}

export function StatsCards({
  totalResources,
  favoritesCount,
  collectionsCount,
  tagsCount,
  onSelectAll,
  onSelectFavorites,
}: StatsCardsProps) {
  const { t } = useI18n();
  return (
    <section
      aria-label="Workspace statistics"
      className="grid grid-cols-2 gap-3 sm:gap-3.5 lg:grid-cols-4"
    >
      <button
        type="button"
        onClick={onSelectAll}
        className="flex items-center gap-2.5 rounded-xl border border-[#222222] bg-[#141414] px-3 py-3 text-left transition-colors hover:border-[#333333] focus-visible:ring-2 focus-visible:ring-white/30 focus-visible:outline-none sm:gap-3.5 sm:px-4 sm:py-3.5"
      >
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#142336] text-[#3B82F6] sm:h-10 sm:w-10">
          <Bookmark className="h-[17px] w-[17px] sm:h-[18px] sm:w-[18px]" />
        </div>
        <div className="min-w-0">
          <div className="text-[20px] leading-none font-bold text-[#FAFAFA] tabular-nums sm:text-[22px]">
            {totalResources}
          </div>
          <div className="mt-1.5 text-[11.5px] whitespace-nowrap text-[#8C8C8C] sm:text-[12px]">
            {t("stats.totalResources")}
          </div>
        </div>
      </button>

      <button
        type="button"
        onClick={onSelectFavorites}
        className="flex items-center gap-2.5 rounded-xl border border-[#222222] bg-[#141414] px-3 py-3 text-left transition-colors hover:border-[#333333] focus-visible:ring-2 focus-visible:ring-white/30 focus-visible:outline-none sm:gap-3.5 sm:px-4 sm:py-3.5"
      >
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#2C1E10] text-[#F59E0B] sm:h-10 sm:w-10">
          <Star className="h-[17px] w-[17px] sm:h-[18px] sm:w-[18px]" />
        </div>
        <div className="min-w-0">
          <div className="text-[20px] leading-none font-bold text-[#FAFAFA] tabular-nums sm:text-[22px]">
            {favoritesCount}
          </div>
          <div className="mt-1.5 text-[11.5px] whitespace-nowrap text-[#8C8C8C] sm:text-[12px]">
            {t("stats.favorites")}
          </div>
        </div>
      </button>

      <div className="flex items-center gap-2.5 rounded-xl border border-[#222222] bg-[#141414] px-3 py-3 sm:gap-3.5 sm:px-4 sm:py-3.5">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#231736] text-[#A855F7] sm:h-10 sm:w-10">
          <Folder className="h-[17px] w-[17px] sm:h-[18px] sm:w-[18px]" />
        </div>
        <div className="min-w-0">
          <div className="text-[20px] leading-none font-bold text-[#FAFAFA] tabular-nums sm:text-[22px]">
            {collectionsCount}
          </div>
          <div className="mt-1.5 text-[11.5px] whitespace-nowrap text-[#8C8C8C] sm:text-[12px]">
            {t("stats.collections")}
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2.5 rounded-xl border border-[#222222] bg-[#141414] px-3 py-3 sm:gap-3.5 sm:px-4 sm:py-3.5">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#12261F] text-[#10B981] sm:h-10 sm:w-10">
          <Tag className="h-[17px] w-[17px] sm:h-[18px] sm:w-[18px]" />
        </div>
        <div className="min-w-0">
          <div className="text-[20px] leading-none font-bold text-[#FAFAFA] tabular-nums sm:text-[22px]">
            {tagsCount}
          </div>
          <div className="mt-1.5 text-[11.5px] whitespace-nowrap text-[#8C8C8C] sm:text-[12px]">
            {t("stats.tagsUsed")}
          </div>
        </div>
      </div>
    </section>
  );
}
