import { cva, type VariantProps } from "class-variance-authority";
import type { HTMLAttributes } from "react";
import { cn } from "../../lib/utils";

export type TagTone = "neutral" | "blue" | "purple" | "cyan" | "emerald" | "amber" | "rose";

export const badgeVariants = cva(
  "inline-flex items-center gap-1 border font-medium transition-colors select-none",
  {
    variants: {
      tone: {
        neutral: "border-white/[0.06] bg-[#262626] text-[#E5E5E5]",
        blue: "border-[#3B82F6]/15 bg-[#142338] text-[#60A5FA]",
        purple: "border-[#A855F7]/15 bg-[#231736] text-[#C084FC]",
        cyan: "border-[#22D3EE]/15 bg-[#11262D] text-[#22D3EE]",
        emerald: "border-[#34D399]/15 bg-[#12261F] text-[#34D399]",
        amber: "border-[#F59E0B]/15 bg-[#2B1F11] text-[#FBBF24]",
        rose: "border-[#FB7185]/15 bg-[#30161E] text-[#FB7185]",
      },
      size: {
        card: "rounded-[4px] border-transparent px-1.5 py-[2px] text-[10.5px] leading-tight",
        sidebar: "rounded-[6px] px-2 py-1 text-[11.5px] leading-none",
      },
    },
    defaultVariants: {
      tone: "neutral",
      size: "card",
    },
  },
);

export interface BadgeProps
  extends HTMLAttributes<HTMLSpanElement>, VariantProps<typeof badgeVariants> {}

export function Badge({ className, tone, size, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ tone, size }), className)} {...props} />;
}
