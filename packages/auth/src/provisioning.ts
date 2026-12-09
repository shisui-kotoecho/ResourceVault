import { randomBytes } from "node:crypto";
import { type Database, schema } from "@rv/database";
import { and, eq } from "drizzle-orm";

function buildPersonalWorkspaceSlug(email: string, userId: string): string {
  const localPart = (email.split("@")[0] ?? "personal")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  const suffix = userId.replace(/-/g, "").slice(-8) || randomBytes(4).toString("hex");
  return `${localPart || "personal"}-${suffix}`;
}

export interface ProvisionedWorkspaceResult {
  readonly workspaceId: string;
  readonly slug: string;
}

/**
 * Automatically provisions a user's Personal Workspace, owner membership,
 * default user_settings, and registration audit log on first signup.
 * Idempotent if invoked more than once for the same user.
 */
export async function provisionPersonalWorkspace(
  db: Database,
  user: { readonly id: string; readonly name: string; readonly email: string },
): Promise<ProvisionedWorkspaceResult> {
  const existing = await db
    .select({
      id: schema.workspaces.id,
      slug: schema.workspaces.slug,
    })
    .from(schema.workspaces)
    .where(and(eq(schema.workspaces.ownerId, user.id), eq(schema.workspaces.type, "personal")))
    .limit(1);

  if (existing[0]) {
    return { workspaceId: existing[0].id, slug: existing[0].slug };
  }

  const slug = buildPersonalWorkspaceSlug(user.email, user.id);
  const workspaceName = user.name.trim() ? `${user.name.trim()}'s Vault` : "Personal Vault";

  return db.transaction(async (tx) => {
    const [workspace] = await tx
      .insert(schema.workspaces)
      .values({
        name: workspaceName,
        slug,
        type: "personal",
        ownerId: user.id,
      })
      .returning({ id: schema.workspaces.id, slug: schema.workspaces.slug });

    if (!workspace) {
      throw new Error("Failed to create personal workspace during user provisioning.");
    }

    await tx.insert(schema.workspaceMembers).values({
      workspaceId: workspace.id,
      userId: user.id,
      role: "owner",
    });

    await tx
      .insert(schema.userSettings)
      .values({
        userId: user.id,
        defaultWorkspaceId: workspace.id,
        defaultViewMode: "grid",
        defaultSort: "updated_desc",
        locale: "en",
        fetchMetadataEnabled: true,
      })
      .onConflictDoNothing();

    await tx.insert(schema.auditLogs).values({
      workspaceId: workspace.id,
      actorUserId: user.id,
      actorType: "system",
      action: "auth.user_registered",
      entityType: "user",
      entityId: user.id,
      metadata: { personalWorkspaceSlug: workspace.slug },
    });

    return { workspaceId: workspace.id, slug: workspace.slug };
  });
}
