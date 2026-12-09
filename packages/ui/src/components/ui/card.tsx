import type { HTMLAttributes } from "react";
import { cn } from "../../lib/utils";

export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("rounded-xl border border-[#242424] bg-[#141414] text-[#FAFAFA]", className)}
      {...props}
    />
  );
}
