"use client";

import type { UserProfileDto } from "@rv/types";
import { ArrowLeft, Settings2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { useI18n } from "@/i18n";
import { ProfileSettingsPanel } from "./profile-settings-panel";

export function ProfilePageShell({
  initialProfile,
  emailChangedBanner = false,
}: {
  readonly initialProfile: UserProfileDto;
  readonly emailChangedBanner?: boolean;
}) {
  const { t } = useI18n();
  const [profile, setProfile] = useState<UserProfileDto>(initialProfile);

  return (
    <div className="flex min-h-screen w-full flex-col bg-[#171717] p-2 text-[#FAFAFA] sm:p-3">
      <div className="mx-auto flex w-full max-w-5xl flex-1 flex-col rounded-xl border border-[#222222] bg-[#0A0A0A] p-5 sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#222222] pb-5">
          <div className="space-y-1">
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 text-[12px] text-[#8C8C8C] transition-colors hover:text-[#FAFAFA]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>{t("settings.backToVault")}</span>
            </Link>
            <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-[#FAFAFA]">
              {t("profile.pageTitle")}
            </h1>
            <p className="text-[13px] text-[#8C8C8C]">
              {t("settings.signedInAs")} <span className="text-[#E5E5E5]">{profile.email}</span>
            </p>
          </div>

          <Link
            href="/settings"
            className="inline-flex h-9 items-center gap-2 rounded-lg border border-[#2A2A2A] bg-[#141414] px-3.5 text-[12.5px] font-medium text-[#E5E5E5] transition-colors hover:border-[#3A3A3A] hover:bg-[#1C1C1C]"
          >
            <Settings2 className="h-3.5 w-3.5 text-[#A3A3A3]" />
            <span>{t("nav.settings")}</span>
          </Link>
        </div>

        <div className="mt-6 flex-1">
          <ProfileSettingsPanel
            initialProfile={profile}
            emailChangedBanner={emailChangedBanner}
            onProfileUpdated={setProfile}
          />
        </div>
      </div>
    </div>
  );
}
