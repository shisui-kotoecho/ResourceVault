import { WorkspaceAuthorizationService } from "@rv/auth";
import { eq, getDatabase, schema, type Database } from "@rv/database";
import type { ActorContext, CurrentActorProfileDto } from "@rv/types";
import { parseStoredUserAvatar } from "./profile";

export type CurrentActorProfile = CurrentActorProfileDto;

export async function getCurrentActorProfile(
  actor: ActorContext,
  db: Database = getDatabase(),
): Promise<CurrentActorProfileDto> {
  const authz = new WorkspaceAuthorizationService(db);
  const [allWorkspaces, [userRow]] = await Promise.all([
    authz.listUserWorkspaces(actor.userId),
    db
      .select({
        name: schema.users.name,
        email: schema.users.email,
        emailVerified: schema.users.emailVerified,
        image: schema.users.image,
      })
      .from(schema.users)
      .where(eq(schema.users.id, actor.userId))
      .limit(1),
  ]);
  const visibleWorkspaces =
    actor.authMethod === "api_token"
      ? actor.tokenWorkspaceId
        ? allWorkspaces.filter((ws) => ws.id === actor.tokenWorkspaceId)
        : []
      : allWorkspaces;
  const avatar = parseStoredUserAvatar(userRow?.image);

  return {
    userId: actor.userId,
    name: userRow?.name,
    email: userRow?.email ?? actor.email,
    emailVerified: userRow?.emailVerified,
    avatarType: avatar.avatarType,
    avatarPresetId: avatar.avatarPresetId,
    avatarUrl: avatar.avatarUrl,
    authMethod: actor.authMethod,
    channel: actor.channel,
    apiTokenId: actor.apiTokenId ?? null,
    tokenWorkspaceId: actor.tokenWorkspaceId ?? null,
    tokenScopes: actor.tokenScopes ? [...actor.tokenScopes] : null,
    workspaces: visibleWorkspaces,
  };
}
