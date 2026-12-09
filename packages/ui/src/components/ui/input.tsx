import type { InputHTMLAttributes, TextareaHTMLAttributes } from "react";
import { cn } from "../../lib/utils";

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={cn(
        "flex h-9 w-full rounded-lg border border-[#2A2A2A] bg-[#121212] px-3 py-1.5 text-[13px] text-[#FAFAFA] transition-colors placeholder:text-[#737373] focus-visible:border-[#404040] focus-visible:ring-2 focus-visible:ring-white/15 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

export function Textarea({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      className={cn(
        "flex min-h-[84px] w-full rounded-lg border border-[#2A2A2A] bg-[#121212] px-3 py-2 text-[13px] text-[#FAFAFA] transition-colors placeholder:text-[#737373] focus-visible:border-[#404040] focus-visible:ring-2 focus-visible:ring-white/15 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}
