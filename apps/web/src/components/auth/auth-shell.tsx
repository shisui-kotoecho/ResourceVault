"use client";

import type { ReactNode } from "react";
import { Globe, ShieldCheck } from "lucide-react";
import { useI18n } from "@/i18n";

interface AuthShellProps {
  readonly title: string;
  readonly subtitle: string;
  readonly children: ReactNode;
  readonly footer: ReactNode;
}

export function AuthShell({ title, subtitle, children, footer }: AuthShellProps) {
  const { t } = useI18n();
  return (
    <div className="flex min-h-screen w-full flex-col bg-[#171717] p-2 text-[#FAFAFA] sm:p-3">
      <div className="flex flex-1 flex-col items-center justify-center rounded-xl border border-[#222222] bg-[#0A0A0A] px-4 py-10 sm:px-6">
        <div className="w-full max-w-[400px] space-y-6">
          {/* Brand Header matching Dashboard Sidebar Orb */}
          <div className="flex flex-col items-center text-center">
            <div className="flex items-center gap-2.5">
              <span
                aria-hidden="true"
                className="h-7 w-7 shrink-0 rounded-full bg-gradient-to-br from-[#6366F1] via-[#9333EA] to-[#DDD6FE] shadow-inner"
              />
              <span className="text-[16px] font-semibold tracking-[-0.015em] text-[#FAFAFA]">
                {t("app.name")}
              </span>
            </div>
            <h1 className="mt-5 text-[20px] font-semibold tracking-[-0.02em] text-[#FAFAFA]">
              {title}
            </h1>
            <p className="mt-1.5 text-[13px] leading-relaxed text-[#8C8C8C]">{subtitle}</p>
          </div>

          {/* Auth Card Surface (#141414) */}
          <div className="rounded-xl border border-[#232323] bg-[#141414] p-6 shadow-2xl">
            {children}
          </div>

          {/* Footer Navigation Link */}
          <div className="text-center text-[13px] text-[#8C8C8C]">{footer}</div>

          {/* Subtle Self-Hosted Trust Bar */}
          <div className="flex items-center justify-center gap-4 pt-2 text-[11.5px] text-[#737373]">
            <span className="inline-flex items-center gap-1.5">
              <Globe className="h-3.5 w-3.5" />
              <span>{t("app.selfHosted")}</span>
            </span>
            <span aria-hidden="true" className="text-[#2A2A2A]">
              •
            </span>
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>{t("app.privateWorkspace")}</span>
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
