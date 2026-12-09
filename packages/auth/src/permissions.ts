import { type Database, schema } from "@rv/database";
import type { ActorContext, PermissionScope, WorkspaceRole } from "@rv/types";
import { and, eq } from "drizzle-orm";
import { AuthError } from "./errors";

const VIEWER_PERMISSIONS: readonly PermissionScope[] = [
  "resources:read",
  "collections:read",
  "tags:read",
  "export:read",
];

const EDITOR_PERMISSIONS: readonly PermissionScope[] = [
  ...VIEWER_PERMISSIONS,
  "resources:write",
  "collections:write",
  "tags:write",
];

const ADMIN_PERMISSIONS: readonly PermissionScope[] = [
  ...EDITOR_PERMISSIONS,
  "resources:delete",
  "workspace:admin",
];

const OWNER_PERMISSIONS: readonly PermissionScope[] = [...ADMIN_PERMISSIONS];

const ROLE_PERMISSION_MAP: Record<WorkspaceRole, readonly PermissionScope[]> = {
  viewer: VIEWER_PERMISSIONS,
  editor: EDITOR_PERMISSIONS,
  admin: ADMIN_PERMISSIONS,
  owner: OWNER_PERMISSIONS,
};

export function getRolePermissions(role: WorkspaceRole): readonly PermissionScope[] {
  return ROLE_PERMISSION_MAP[role];
}

/**
 * EffectivePermissions = RolePermissions(member.role) ∩ TokenScopes(actor.tokenScopes).
 * For session actors (no tokenScopes), returns all RolePermissions for their live workspace role.
 */
export function computeEffectivePermissions(
  role: WorkspaceRole,
  tokenScopes?: readonly PermissionScope[],
): ReadonlySet<PermissionScope> {
  const roleSet = new Set<PermissionScope>(ROLE_PERMISSION_MAP[role]);
  if (!tokenScopes) {
    return roleSet;
  }

  const intersected = new Set<PermissionScope>();
  for (const scope of tokenScopes) {
    if (roleSet.has(scope)) {
      intersected.add(scope);
    }
  }
  return intersected;
}

export interface AuthorizationService {
  assertCan(actor: ActorContext, permission: PermissionScope, workspaceId: string): Promise<void>;
}

export interface WorkspaceMembershipInfo {
  readonly membershipId: string;
  readonly workspaceId: string;
  readonly userId: string;
  readonly role: WorkspaceRole;
}

export interface UserWorkspaceSummary {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly type: "personal" | "team";
  readonly role: WorkspaceRole;
}

export class WorkspaceAuthorizationService implements AuthorizationService {
  constructor(private readonly db: Database) {}

  async getMembership(
    userId: string,
    workspaceId: string,
  ): Promise<WorkspaceMembershipInfo | null> {
    const rows = await this.db
      .select({
        membershipId: schema.workspaceMembers.id,
        workspaceId: schema.workspaceMembers.workspaceId,
        userId: schema.workspaceMembers.userId,
        role: schema.workspaceMembers.role,
      })
      .from(schema.workspaceMembers)
      .where(
        and(
          eq(schema.workspaceMembers.workspaceId, workspaceId),
          eq(schema.workspaceMembers.userId, userId),
        ),
      )
      .limit(1);

    const row = rows[0];
    return row ?? null;
  }

  async assertMembership(
    actor: ActorContext,
    workspaceId: string,
  ): Promise<WorkspaceMembershipInfo> {
    if (!actor.userId) {
      throw new AuthError("UNAUTHORIZED", "Authentication required.");
    }

    if (actor.authMethod === "api_token" && actor.tokenWorkspaceId !== workspaceId) {
      throw new AuthError(
        "FORBIDDEN",
        "API token is pinned to a different workspace and cannot access this workspace.",
      );
    }

    const membership = await this.getMembership(actor.userId, workspaceId);
    if (!membership) {
      throw new AuthError("FORBIDDEN", "You do not have access to this workspace.");
    }

    return membership;
  }

  async assertCan(
    actor: ActorContext,
    permission: PermissionScope,
    workspaceId: string,
  ): Promise<void> {
    const membership = await this.assertMembership(actor, workspaceId);
    const effective = computeEffectivePermissions(membership.role, actor.tokenScopes);

    if (!effective.has(permission)) {
      throw new AuthError("FORBIDDEN", `Missing required permission '${permission}' in workspace.`);
    }
  }

  /**
   * Permanent deletion / purge permission check per docs/PRODUCT_SPEC.md:
   * - Owner & Admin: can permanently delete any trashed resource in workspace (subject to PAT scope).
   * - Editor: can permanently delete only resources they own (subject to PAT scope).
   * - Viewer: never allowed.
   */
  async assertCanDeleteResource(
    actor: ActorContext,
    workspaceId: string,
    resourceOwnerId: string,
  ): Promise<void> {
    const membership = await this.assertMembership(actor, workspaceId);

    if (actor.tokenScopes && !actor.tokenScopes.includes("resources:delete")) {
      throw new AuthError("FORBIDDEN", "API token lacks required 'resources:delete' scope.");
    }

    if (membership.role === "owner" || membership.role === "admin") {
      return;
    }

    if (membership.role === "editor" && resourceOwnerId === actor.userId) {
      return;
    }

    throw new AuthError(
      "FORBIDDEN",
      "You do not have permission to permanently delete this resource.",
    );
  }

  /**
   * Owner-only operations (workspace deletion, ownership transfer) require an interactive session.
   */
  async assertWorkspaceOwner(actor: ActorContext, workspaceId: string): Promise<void> {
    if (actor.authMethod !== "session") {
      throw new AuthError("FORBIDDEN", "Owner-only workspace operations require a session.");
    }
    const membership = await this.assertMembership(actor, workspaceId);
    if (membership.role !== "owner") {
      throw new AuthError("FORBIDDEN", "Only the workspace owner may perform this action.");
    }
  }

  async listUserWorkspaces(userId: string): Promise<UserWorkspaceSummary[]> {
    return this.db
      .select({
        id: schema.workspaces.id,
        name: schema.workspaces.name,
        slug: schema.workspaces.slug,
        type: schema.workspaces.type,
        role: schema.workspaceMembers.role,
      })
      .from(schema.workspaceMembers)
      .innerJoin(schema.workspaces, eq(schema.workspaceMembers.workspaceId, schema.workspaces.id))
      .where(eq(schema.workspaceMembers.userId, userId));
  }
}
