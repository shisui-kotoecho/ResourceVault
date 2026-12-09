import type { AvatarType, BuiltInAvatarId, WorkspaceType } from "./domain";
import type { ActorChannel, ActorContext, PermissionScope, WorkspaceRole } from "./index";

export const API_TOKEN_CHANNEL_HINTS = ["mcp", "extension", "api"] as const;
export type ApiTokenChannelHint = (typeof API_TOKEN_CHANNEL_HINTS)[number];

export interface ApiTokenDto {
  readonly id: string;
  readonly workspaceId: string;
  readonly userId: string;
  readonly name: string;
  readonly tokenPrefix: string;
  readonly scopes: readonly PermissionScope[];
  readonly channelHint: ApiTokenChannelHint;
  readonly lastUsedAt: string | null;
  readonly expiresAt: string | null;
  readonly revokedAt: string | null;
  readonly createdAt: string;
}

export interface CreatedApiTokenDto {
  readonly token: string;
  readonly record: ApiTokenDto;
}

export interface CurrentActorWorkspaceSummaryDto {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly type: WorkspaceType;
  readonly role: WorkspaceRole;
}

export interface CurrentActorProfileDto {
  readonly userId: string;
  readonly name?: string;
  readonly email: string;
  readonly emailVerified?: boolean;
  readonly avatarType?: AvatarType;
  readonly avatarPresetId?: BuiltInAvatarId | null;
  readonly avatarUrl?: string | null;
  readonly authMethod: ActorContext["authMethod"];
  readonly channel: ActorChannel;
  readonly apiTokenId: string | null;
  readonly tokenWorkspaceId: string | null;
  readonly tokenScopes: readonly PermissionScope[] | null;
  readonly workspaces: readonly CurrentActorWorkspaceSummaryDto[];
}
