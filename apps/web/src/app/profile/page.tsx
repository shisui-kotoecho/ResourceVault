import { UserProfileService } from "@rv/api";
import { getAuth } from "@rv/auth";
import type { ActorContext } from "@rv/types";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { ProfilePageShell } from "@/components/profile/profile-page-shell";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Profile — ResourceVault",
  description:
    "Manage your ResourceVault profile, avatar picture, display name, and verified email address.",
};

interface ProfilePageProps {
  readonly searchParams: Promise<{
    readonly emailChanged?: string;
  }>;
}

export default async function ProfilePage({ searchParams }: ProfilePageProps) {
  const params = await searchParams;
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

  const profileService = new UserProfileService();
  const profile = await profileService.getProfile(actor);

  return (
    <ProfilePageShell initialProfile={profile} emailChangedBanner={params.emailChanged === "1"} />
  );
}
