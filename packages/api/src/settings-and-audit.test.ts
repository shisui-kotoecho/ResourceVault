import { provisionPersonalWorkspace } from "@rv/auth";
import { schema, type Database } from "@rv/database";
import { createTestDatabase, type TestDatabaseHandle } from "@rv/database/testing";
import type { ActorContext } from "@rv/types";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ResourceService } from "./resources";
import { AuditLogService, UserSettingsService } from "./settings-and-audit";

async function seedUser(db: Database, email: string) {
  const [user] = await db
    .insert(schema.users)
    .values({ name: email.split("@")[0]!, email, emailVerified: true })
    .returning();
  if (!user) throw new Error("Failed to seed user");
  const provisioned = await provisionPersonalWorkspace(db, {
    id: user.id,
    name: user.name,
    email: user.email,
  });
  const actor: ActorContext = {
    userId: user.id,
    email: user.email,
    authMethod: "session",
    channel: "web",
  };
  return { actor, workspaceId: provisioned.workspaceId };
}

describe("UserSettingsService & AuditLogService", () => {
  let ctx: TestDatabaseHandle;

  beforeAll(async () => {
    ctx = await createTestDatabase();
  });

  afterAll(async () => {
    await ctx.close();
  });

  it("persists and validates user settings including locale and defaults", async () => {
    const { actor } = await seedUser(ctx.db, "settings@test.local");
    const service = new UserSettingsService(ctx.db);

    const defaults = await service.getForActor(actor);
    expect(defaults.locale).toBe("en");
    expect(defaults.defaultView).toBe("grid");

    const updated = await service.updateForActor(actor, {
      locale: "es",
      defaultView: "list",
      defaultSort: "title_asc",
      metadataFetchOptIn: false,
    });
    expect(updated.locale).toBe("es");
    expect(updated.defaultView).toBe("list");
    expect(updated.defaultSort).toBe("title_asc");
    expect(updated.metadataFetchOptIn).toBe(false);

    await expect(service.updateForActor(actor, { locale: "xx-invalid" })).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      statusCode: 400,
    });
  });

  it("allows workspace owners to inspect audit logs & members, and blocks non-admin viewers/editors", async () => {
    const { actor: owner, workspaceId } = await seedUser(ctx.db, "audit-owner@test.local");
    const { actor: viewer } = await seedUser(ctx.db, "audit-viewer@test.local");

    // Add viewer member to owner's workspace
    await ctx.db.insert(schema.workspaceMembers).values({
      workspaceId,
      userId: viewer.userId,
      role: "viewer",
    });

    const resources = new ResourceService(ctx.db);
    await resources.create(owner, workspaceId, {
      title: "Audited Bookmark",
      url: "https://example.org",
      resourceTypeSlug: "bookmark",
    });

    const auditService = new AuditLogService(ctx.db);

    // Owner sees audit log entries
    const logs = await auditService.listForWorkspace(owner, workspaceId);
    expect(logs.some((e) => e.action === "resource.create")).toBe(true);

    // Viewer cannot read audit logs (403 FORBIDDEN)
    await expect(auditService.listForWorkspace(viewer, workspaceId)).rejects.toMatchObject({
      statusCode: 403,
    });

    // Both members can list workspace roster
    const members = await auditService.listMembers(viewer, workspaceId);
    expect(members.length).toBe(2);
  });
});
