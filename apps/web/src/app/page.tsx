import { parseStoredUserAvatar, SyncService, WorkspaceService } from "@rv/api";
import { getAuth } from "@rv/auth";
import type { ActorContext, WorkspaceDto } from "@rv/types";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { UiStateMode } from "@/components/dashboard/dashboard-toolbar";
import { ResourceVaultDashboard } from "@/components/dashboard/resource-vault-dashboard";

export const dynamic = "force-dynamic";

interface HomePageProps {
  readonly searchParams: Promise<{
    readonly demo?: string;
    readonly state?: string;
  }>;
}

const VALID_STATES = new Set<UiStateMode>(["ready", "loading", "empty", "error"]);

export default async function HomePage({ searchParams }: HomePageProps) {
  const params = await searchParams;

  // Keep static seed preview mode cleanly accessible for visual checks via /?demo=1
  if (params.demo === "1") {
    const rawState = params.state as UiStateMode | undefined;
    const initialUiState: UiStateMode = rawState && VALID_STATES.has(rawState) ? rawState : "ready";
    return <ResourceVaultDashboard mode="demo" initialUiState={initialUiState} />;
  }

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

  let initialWorkspaces: WorkspaceDto[] = [];
  let initialSyncAnchor: { readonly workspaceId: string; readonly latestSeq: number } | undefined;
  try {
    const workspaceService = new WorkspaceService();
    initialWorkspaces = await workspaceService.listForActor(actor);
    const primaryWorkspace =
      initialWorkspaces.find((ws) => ws.type === "personal") ?? initialWorkspaces[0];
    if (primaryWorkspace) {
      const syncService = new SyncService();
      const state = await syncService.getSyncState(actor, primaryWorkspace.id);
      initialSyncAnchor = {
        workspaceId: primaryWorkspace.id,
        latestSeq: state.latestSeq,
      };
    }
  } catch {
    // Allow client dashboard to retry fetching workspaces with a visible Retry state if DB is temporarily unavailable.
  }

  const parsedAvatar = parseStoredUserAvatar(session.user.image);

  return (
    <ResourceVaultDashboard
      mode="live"
      currentUser={{
        id: session.user.id,
        name: session.user.name,
        email: session.user.email,
        avatarType: parsedAvatar.avatarType,
        avatarPresetId: parsedAvatar.avatarPresetId,
        avatarUrl: parsedAvatar.avatarUrl,
      }}
      initialWorkspaces={initialWorkspaces}
      initialSyncAnchor={initialSyncAnchor}
    />
  );
}
