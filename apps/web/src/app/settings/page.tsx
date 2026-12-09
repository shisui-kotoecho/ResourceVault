import { UserProfileService, UserSettingsService, WorkspaceService } from "@rv/api";
import { getAuth } from "@rv/auth";
import type { ActorContext, UserProfileDto, UserSettingsDto, WorkspaceDto } from "@rv/types";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { SettingsView } from "@/components/settings/settings-view";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Settings & Audit Log — ResourceVault",
  description:
    "Manage your ResourceVault preferences, language, scoped API tokens, workspace members, and security audit log.",
};

export default async function SettingsPage() {
  const requestHeaders = await headers();
  const cookieHeader = requestHeaders.get("cookie");
  if (!cookieHeader || !cookieHeader.includes("better-auth.session_token")) {
    redirect("/sign-in");
  }

  const session = await getAuth()
    .api.getSession({ headers: requestHeaders })
    .catch(() => null);

  if (!session?.user) {
    redirect("/sign-in");
  }

  const actor: ActorContext = {
    userId: session.user.id,
    email: session.user.email,
    authMethod: "session",
    channel: "web",
  };

  let workspaces: WorkspaceDto[] = [];
  let initialSettings: UserSettingsDto = {
    locale: "en",
    defaultView: "grid",
    defaultSort: "date_desc",
    metadataFetchOptIn: true,
    updatedAt: new Date(0).toISOString(),
  };
  let initialProfile: UserProfileDto = {
    id: session.user.id,
    name: session.user.name,
    username: null,
    email: session.user.email,
    emailVerified: Boolean(session.user.emailVerified),
    avatarType: "none",
    avatarPresetId: null,
    avatarUrl: null,
    maxAvatarBytes: 2_097_152,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  try {
    const workspaceService = new WorkspaceService();
    const settingsService = new UserSettingsService();
    const profileService = new UserProfileService();
    [workspaces, initialSettings, initialProfile] = await Promise.all([
      workspaceService.listForActor(actor),
      settingsService.getForActor(actor),
      profileService.getProfile(actor),
    ]);
  } catch {
    // Client view handles empty state cleanly
  }

  return (
    <SettingsView
      user={{ name: initialProfile.name, email: initialProfile.email }}
      initialProfile={initialProfile}
      workspaces={workspaces}
      initialSettings={initialSettings}
    />
  );
}
