import { WorkspaceService } from "@rv/api";
import { getAuth } from "@rv/auth";
import type { ActorContext, WorkspaceDto } from "@rv/types";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { ExtensionConnectClient } from "@/components/extension/extension-connect-client";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Connect Browser Extension — ResourceVault",
  description:
    "Generate a scoped, zero-password Personal Access Token to connect the ResourceVault browser extension.",
};

export default async function ExtensionConnectPage() {
  // Fast-path unauthenticated visitors to /sign-in without hitting the database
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
  let initialLoadError: string | null = null;
  try {
    const workspaceService = new WorkspaceService();
    workspaces = await workspaceService.listForActor(actor);
  } catch {
    initialLoadError =
      "Unable to load your workspaces right now. Please refresh the page and try again.";
  }

  return (
    <ExtensionConnectClient
      currentUser={{
        id: session.user.id,
        name: session.user.name,
        email: session.user.email,
      }}
      workspaces={workspaces}
      initialLoadError={initialLoadError}
    />
  );
}
