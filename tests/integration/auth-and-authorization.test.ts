import { getCurrentActorProfile, TokenService } from "@rv/api";
import {
  ApiTokenService,
  AuthError,
  ConsoleEmailProvider,
  createAuth,
  createEmailProvider,
  requireActorFromHeaders,
  resolveActorFromHeaders,
  SmtpEmailProvider,
  WorkspaceAuthorizationService,
  type AuthInstance,
} from "@rv/auth";
import { parseServerEnv } from "@rv/config";
import { eq, isUuidV7, schema } from "@rv/database";
import { createTestDatabase, type TestDatabaseHandle } from "@rv/database/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const BASE_URL = "http://localhost:3000";

function extractCookieHeader(response: Response): string {
  const getSetCookie = (response.headers as Headers & { getSetCookie?: () => string[] })
    .getSetCookie;
  const cookies = getSetCookie ? getSetCookie.call(response.headers) : [];
  if (cookies.length === 0) {
    const single = response.headers.get("set-cookie");
    if (single) cookies.push(single);
  }
  return cookies
    .map((entry) => entry.split(";")[0]?.trim())
    .filter((pair): pair is string => Boolean(pair))
    .join("; ");
}

async function postAuth(
  auth: AuthInstance,
  path: string,
  body: Record<string, unknown>,
  cookie?: string,
): Promise<Response> {
  const headers = new Headers({
    "content-type": "application/json",
    origin: BASE_URL,
  });
  if (cookie) {
    headers.set("cookie", cookie);
  }
  return auth.handler(
    new Request(`${BASE_URL}${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    }),
  );
}

describe("Authentication, email providers, sessions, RBAC, PATs, and user isolation", () => {
  let handle: TestDatabaseHandle;
  let emailProvider: ConsoleEmailProvider;
  let auth: AuthInstance;

  beforeAll(async () => {
    handle = await createTestDatabase({ seed: true });
    emailProvider = new ConsoleEmailProvider({ silent: true });
    const env = parseServerEnv({
      NODE_ENV: "test",
      APP_URL: BASE_URL,
      AUTH_SECRET: "test-secret-with-at-least-32-characters-123456",
      AUTH_REQUIRE_EMAIL_VERIFICATION: "false",
      EMAIL_PROVIDER: "console",
    });
    auth = createAuth({
      db: handle.db,
      env,
      emailProvider,
      enableNextCookies: false,
    });
  });

  afterAll(async () => {
    await handle.close();
  });

  it("supports configurable console (local zero-SMTP) and SMTP email providers", () => {
    const consoleEnv = parseServerEnv({ NODE_ENV: "test", EMAIL_PROVIDER: "console" });
    expect(createEmailProvider(consoleEnv, { silent: true })).toBeInstanceOf(ConsoleEmailProvider);

    const smtpEnv = parseServerEnv({
      NODE_ENV: "test",
      EMAIL_PROVIDER: "smtp",
      SMTP_HOST: "mail.example.org",
      SMTP_PORT: "587",
      SMTP_FROM: "ResourceVault <noreply@example.org>",
    });
    expect(createEmailProvider(smtpEnv)).toBeInstanceOf(SmtpEmailProvider);
  });

  it("registers a user in local mode, auto-provisions Personal Workspace, signs in, resolves session, and signs out", async () => {
    const signUpRes = await postAuth(auth, "/api/auth/sign-up/email", {
      name: "Alice Local",
      email: "alice@example.com",
      password: "SuperSecurePassword123!",
    });
    expect(signUpRes.status).toBe(200);
    const signUpBody = (await signUpRes.json()) as { user: { id: string; email: string } };
    expect(isUuidV7(signUpBody.user.id)).toBe(true);

    // Verification email emitted to ConsoleEmailProvider without any external email service
    expect(emailProvider.sentMessages.some((m) => m.to === "alice@example.com")).toBe(true);

    // Personal workspace, owner membership, user settings, and audit log automatically provisioned
    const authz = new WorkspaceAuthorizationService(handle.db);
    const workspaces = await authz.listUserWorkspaces(signUpBody.user.id);
    expect(workspaces).toHaveLength(1);
    expect(workspaces[0]?.type).toBe("personal");
    expect(workspaces[0]?.role).toBe("owner");

    const settings = await handle.db
      .select()
      .from(schema.userSettings)
      .where(eq(schema.userSettings.userId, signUpBody.user.id));
    expect(settings).toHaveLength(1);
    expect(settings[0]?.defaultWorkspaceId).toBe(workspaces[0]?.id);

    // Wrong password rejected
    const badLogin = await postAuth(auth, "/api/auth/sign-in/email", {
      email: "alice@example.com",
      password: "WrongPassword999!",
    });
    expect(badLogin.status).toBeGreaterThanOrEqual(400);

    // Valid sign-in returns session cookie
    const signInRes = await postAuth(auth, "/api/auth/sign-in/email", {
      email: "alice@example.com",
      password: "SuperSecurePassword123!",
    });
    expect(signInRes.status).toBe(200);
    const cookie = extractCookieHeader(signInRes);
    expect(cookie).toContain("better-auth.session_token=");

    // Session resolves verified ActorContext (never trusting spoofed headers)
    const authedHeaders = new Headers({
      cookie,
      "x-user-id": "spoofed-attacker-id",
    });
    const actor = await requireActorFromHeaders(authedHeaders, { auth, db: handle.db });
    expect(actor.userId).toBe(signUpBody.user.id);
    expect(actor.email).toBe("alice@example.com");
    expect(actor.authMethod).toBe("session");

    // Unauthenticated request fails with 401
    await expect(
      requireActorFromHeaders(new Headers(), { auth, db: handle.db }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED", statusCode: 401 });

    // Sign out invalidates the session
    const signOutRes = await postAuth(auth, "/api/auth/sign-out", {}, cookie);
    expect(signOutRes.status).toBe(200);

    const afterSignOut = await resolveActorFromHeaders(new Headers({ cookie }), {
      auth,
      db: handle.db,
    });
    expect(afterSignOut).toBeNull();
  });

  it("enforces email verification when AUTH_REQUIRE_EMAIL_VERIFICATION=true and completes verification link flow", async () => {
    const verifyMailer = new ConsoleEmailProvider({ silent: true });
    const strictAuth = createAuth({
      db: handle.db,
      env: parseServerEnv({
        NODE_ENV: "test",
        APP_URL: BASE_URL,
        AUTH_SECRET: "test-secret-with-at-least-32-characters-123456",
        AUTH_REQUIRE_EMAIL_VERIFICATION: "true",
        EMAIL_PROVIDER: "console",
      }),
      emailProvider: verifyMailer,
      enableNextCookies: false,
    });

    const signUpRes = await postAuth(strictAuth, "/api/auth/sign-up/email", {
      name: "Strict User",
      email: "verify-me@example.com",
      password: "VerifyPassword123!",
    });
    expect(signUpRes.status).toBe(200);

    // Sign in before verifying email must be rejected (403)
    const blockedSignIn = await postAuth(strictAuth, "/api/auth/sign-in/email", {
      email: "verify-me@example.com",
      password: "VerifyPassword123!",
    });
    expect(blockedSignIn.status).toBe(403);

    // Extract verification link sent to ConsoleEmailProvider
    const verificationMsg = verifyMailer.sentMessages.find(
      (m) => m.to === "verify-me@example.com" && m.subject.toLowerCase().includes("verify"),
    );
    expect(verificationMsg).toBeDefined();
    const urlMatch = verificationMsg!.text.match(/https?:\/\/\S+/);
    expect(urlMatch).not.toBeNull();

    // Visit verification endpoint
    const verifyRes = await strictAuth.handler(new Request(urlMatch![0], { method: "GET" }));
    expect(verifyRes.status).toBeLessThan(400);

    // Now sign-in succeeds
    const allowedSignIn = await postAuth(strictAuth, "/api/auth/sign-in/email", {
      email: "verify-me@example.com",
      password: "VerifyPassword123!",
    });
    expect(allowedSignIn.status).toBe(200);
  });

  it("completes the full password reset flow via ConsoleEmailProvider", async () => {
    const signUpRes = await postAuth(auth, "/api/auth/sign-up/email", {
      name: "Reset User",
      email: "reset-me@example.com",
      password: "OldPassword123!",
    });
    expect(signUpRes.status).toBe(200);

    const reqResetRes = await postAuth(auth, "/api/auth/request-password-reset", {
      email: "reset-me@example.com",
      redirectTo: `${BASE_URL}/reset-password`,
    });
    expect(reqResetRes.status).toBe(200);

    const resetMsg = emailProvider.sentMessages.find(
      (m) => m.to === "reset-me@example.com" && m.subject.toLowerCase().includes("reset"),
    );
    expect(resetMsg).toBeDefined();

    const resetUrlMatch = resetMsg!.text.match(/https?:\/\/\S+/);
    expect(resetUrlMatch).not.toBeNull();

    // Extract token from Better Auth reset URL (either path segment /reset-password/<token> or ?token=...)
    const parsedResetUrl = new URL(resetUrlMatch![0]);
    const token =
      parsedResetUrl.searchParams.get("token") ??
      parsedResetUrl.pathname.split("/").filter(Boolean).pop();
    expect(token).toBeTruthy();

    const doResetRes = await postAuth(auth, "/api/auth/reset-password", {
      token,
      newPassword: "NewStrongPassword456!",
    });
    expect(doResetRes.status).toBe(200);

    // Old password fails; new password signs in
    const oldLogin = await postAuth(auth, "/api/auth/sign-in/email", {
      email: "reset-me@example.com",
      password: "OldPassword123!",
    });
    expect(oldLogin.status).toBeGreaterThanOrEqual(400);

    const newLogin = await postAuth(auth, "/api/auth/sign-in/email", {
      email: "reset-me@example.com",
      password: "NewStrongPassword456!",
    });
    expect(newLogin.status).toBe(200);
  });

  it("enforces strict user isolation, 4-role RBAC matrix, workspace-pinned PATs, and runtime role downgrade", async () => {
    const registerAndLogin = async (name: string, email: string) => {
      const reg = await postAuth(auth, "/api/auth/sign-up/email", {
        name,
        email,
        password: "TeamPassword123!",
      });
      expect(reg.status).toBe(200);
      const login = await postAuth(auth, "/api/auth/sign-in/email", {
        email,
        password: "TeamPassword123!",
      });
      expect(login.status).toBe(200);
      const cookie = extractCookieHeader(login);
      const actor = await requireActorFromHeaders(new Headers({ cookie }), { auth, db: handle.db });
      return { actor, cookie };
    };

    const ownerUser = await registerAndLogin("Owner One", "owner1@example.com");
    const adminUser = await registerAndLogin("Admin One", "admin1@example.com");
    const editorUser = await registerAndLogin("Editor One", "editor1@example.com");
    const viewerUser = await registerAndLogin("Viewer One", "viewer1@example.com");
    const outsiderUser = await registerAndLogin("Outsider", "outsider@example.com");

    const authz = new WorkspaceAuthorizationService(handle.db);
    const tokenService = new ApiTokenService(handle.db);

    // 1. User isolation: Owner cannot read Outsider's personal workspace and vice versa
    const ownerProfile = await getCurrentActorProfile(ownerUser.actor, handle.db);
    const outsiderProfile = await getCurrentActorProfile(outsiderUser.actor, handle.db);
    const ownerPersonalWsId = ownerProfile.workspaces[0]!.id;
    const outsiderPersonalWsId = outsiderProfile.workspaces[0]!.id;

    expect(ownerPersonalWsId).not.toBe(outsiderPersonalWsId);
    await expect(
      authz.assertCan(ownerUser.actor, "resources:read", outsiderPersonalWsId),
    ).rejects.toThrow(AuthError);
    await expect(
      authz.assertCan(outsiderUser.actor, "resources:read", ownerPersonalWsId),
    ).rejects.toThrow(AuthError);

    // 2. Team Workspace with all 4 roles
    const [teamWs] = await handle.db
      .insert(schema.workspaces)
      .values({
        name: "Core Engineering",
        slug: "core-engineering",
        type: "team",
        ownerId: ownerUser.actor.userId,
      })
      .returning();

    await handle.db.insert(schema.workspaceMembers).values([
      { workspaceId: teamWs!.id, userId: ownerUser.actor.userId, role: "owner" },
      { workspaceId: teamWs!.id, userId: adminUser.actor.userId, role: "admin" },
      { workspaceId: teamWs!.id, userId: editorUser.actor.userId, role: "editor" },
      { workspaceId: teamWs!.id, userId: viewerUser.actor.userId, role: "viewer" },
    ]);

    // Viewer: read/export allowed; write/delete/admin denied
    await expect(
      authz.assertCan(viewerUser.actor, "resources:read", teamWs!.id),
    ).resolves.toBeUndefined();
    await expect(
      authz.assertCan(viewerUser.actor, "export:read", teamWs!.id),
    ).resolves.toBeUndefined();
    await expect(authz.assertCan(viewerUser.actor, "resources:write", teamWs!.id)).rejects.toThrow(
      AuthError,
    );
    await expect(
      authz.assertCanDeleteResource(viewerUser.actor, teamWs!.id, viewerUser.actor.userId),
    ).rejects.toThrow(AuthError);

    // Editor: write allowed + delete own resource allowed; delete other's resource & workspace:admin denied
    await expect(
      authz.assertCan(editorUser.actor, "resources:write", teamWs!.id),
    ).resolves.toBeUndefined();
    await expect(
      authz.assertCanDeleteResource(editorUser.actor, teamWs!.id, editorUser.actor.userId),
    ).resolves.toBeUndefined();
    await expect(
      authz.assertCanDeleteResource(editorUser.actor, teamWs!.id, ownerUser.actor.userId),
    ).rejects.toThrow(AuthError);
    await expect(authz.assertCan(editorUser.actor, "workspace:admin", teamWs!.id)).rejects.toThrow(
      AuthError,
    );

    // Admin: workspace:admin + delete any resource allowed; owner-only action denied
    await expect(
      authz.assertCan(adminUser.actor, "workspace:admin", teamWs!.id),
    ).resolves.toBeUndefined();
    await expect(
      authz.assertCanDeleteResource(adminUser.actor, teamWs!.id, editorUser.actor.userId),
    ).resolves.toBeUndefined();
    await expect(authz.assertWorkspaceOwner(adminUser.actor, teamWs!.id)).rejects.toThrow(
      AuthError,
    );

    // Owner: owner-only action allowed
    await expect(authz.assertWorkspaceOwner(ownerUser.actor, teamWs!.id)).resolves.toBeUndefined();

    // Outsider: denied even read access on team workspace
    await expect(authz.assertCan(outsiderUser.actor, "resources:read", teamWs!.id)).rejects.toThrow(
      AuthError,
    );

    // 3. Scoped PATs: Viewer cannot mint write token
    await expect(
      tokenService.createToken(viewerUser.actor, {
        workspaceId: teamWs!.id,
        name: "Illegal Write Token",
        scopes: ["resources:write"],
      }),
    ).rejects.toThrow(AuthError);

    // Owner mints read-only MCP token pinned to teamWs
    const mcpReadToken = await tokenService.createToken(ownerUser.actor, {
      workspaceId: teamWs!.id,
      name: "MCP Read Only",
      scopes: ["resources:read"],
      channelHint: "mcp",
    });
    expect(mcpReadToken.token.startsWith("rv_live_")).toBe(true);

    const mcpActor = await requireActorFromHeaders(
      new Headers({
        authorization: `Bearer ${mcpReadToken.token}`,
        "x-rv-client": "mcp",
      }),
      { auth, db: handle.db },
    );
    expect(mcpActor.authMethod).toBe("api_token");
    expect(mcpActor.channel).toBe("mcp");
    expect(mcpActor.tokenWorkspaceId).toBe(teamWs!.id);

    // MCP read-only token passes read on teamWs, fails write on teamWs, fails read on owner's OTHER workspace!
    await expect(authz.assertCan(mcpActor, "resources:read", teamWs!.id)).resolves.toBeUndefined();
    await expect(authz.assertCan(mcpActor, "resources:write", teamWs!.id)).rejects.toThrow(
      AuthError,
    );
    await expect(authz.assertCan(mcpActor, "resources:read", ownerPersonalWsId)).rejects.toThrow(
      AuthError,
    );

    // PAT actor profile only exposes its pinned workspace
    const mcpProfile = await getCurrentActorProfile(mcpActor, handle.db);
    expect(mcpProfile.workspaces.map((w) => w.id)).toEqual([teamWs!.id]);

    // 4. Runtime role downgrade immediately caps existing PAT permissions
    const editorWriteToken = await tokenService.createToken(editorUser.actor, {
      workspaceId: teamWs!.id,
      name: "Editor CLI Token",
      scopes: ["resources:read", "resources:write"],
    });
    const editorTokenActor = await requireActorFromHeaders(
      new Headers({ authorization: `Bearer ${editorWriteToken.token}` }),
      { auth, db: handle.db },
    );
    await expect(
      authz.assertCan(editorTokenActor, "resources:write", teamWs!.id),
    ).resolves.toBeUndefined();

    // Downgrade editor -> viewer
    await handle.db
      .update(schema.workspaceMembers)
      .set({ role: "viewer" })
      .where(eq(schema.workspaceMembers.userId, editorUser.actor.userId));

    // Existing write token MUST now fail resources:write at runtime while still allowing read
    await expect(authz.assertCan(editorTokenActor, "resources:write", teamWs!.id)).rejects.toThrow(
      AuthError,
    );
    await expect(
      authz.assertCan(editorTokenActor, "resources:read", teamWs!.id),
    ).resolves.toBeUndefined();

    // 5. Revoking token immediately invalidates Bearer auth and records audit logs
    await tokenService.revokeToken(ownerUser.actor, teamWs!.id, mcpReadToken.record.id);
    await expect(
      requireActorFromHeaders(new Headers({ authorization: `Bearer ${mcpReadToken.token}` }), {
        auth,
        db: handle.db,
      }),
    ).rejects.toMatchObject({ code: "INVALID_TOKEN", statusCode: 401 });

    const auditRows = await handle.db
      .select({ action: schema.auditLogs.action })
      .from(schema.auditLogs)
      .where(eq(schema.auditLogs.workspaceId, teamWs!.id));
    expect(auditRows.map((a) => a.action)).toEqual(
      expect.arrayContaining(["token.create", "token.revoke"]),
    );
  });

  it("manages PAT lifecycle via TokenService with session-only enforcement, RBAC visibility/revocation, expiry, and zero tokenHash exposure", async () => {
    const registerAndLogin = async (name: string, email: string) => {
      const reg = await postAuth(auth, "/api/auth/sign-up/email", {
        name,
        email,
        password: "TokenPassword123!",
      });
      expect(reg.status).toBe(200);
      const login = await postAuth(auth, "/api/auth/sign-in/email", {
        email,
        password: "TokenPassword123!",
      });
      expect(login.status).toBe(200);
      const cookie = extractCookieHeader(login);
      const actor = await requireActorFromHeaders(new Headers({ cookie }), { auth, db: handle.db });
      return { actor, cookie };
    };

    const ownerUser = await registerAndLogin("Token Owner", "tok-owner@example.com");
    const adminUser = await registerAndLogin("Token Admin", "tok-admin@example.com");
    const editorUser = await registerAndLogin("Token Editor", "tok-editor@example.com");
    const viewerUser = await registerAndLogin("Token Viewer", "tok-viewer@example.com");
    const outsiderUser = await registerAndLogin("Token Outsider", "tok-outsider@example.com");

    const ownerPersonalWsId = (await getCurrentActorProfile(ownerUser.actor, handle.db))
      .workspaces[0]!.id;

    const [teamWs] = await handle.db
      .insert(schema.workspaces)
      .values({
        name: "PAT Test Workspace",
        slug: "pat-test-workspace",
        type: "team",
        ownerId: ownerUser.actor.userId,
      })
      .returning();

    await handle.db.insert(schema.workspaceMembers).values([
      { workspaceId: teamWs!.id, userId: ownerUser.actor.userId, role: "owner" },
      { workspaceId: teamWs!.id, userId: adminUser.actor.userId, role: "admin" },
      { workspaceId: teamWs!.id, userId: editorUser.actor.userId, role: "editor" },
      { workspaceId: teamWs!.id, userId: viewerUser.actor.userId, role: "viewer" },
    ]);

    const svc = new TokenService(handle.db);

    // 1. RBAC role capping on create
    await expect(
      svc.create(viewerUser.actor, teamWs!.id, {
        name: "Viewer Write Attempt",
        scopes: ["resources:write"],
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", statusCode: 403 });

    await expect(
      svc.create(editorUser.actor, teamWs!.id, {
        name: "Editor Admin Attempt",
        scopes: ["workspace:admin"],
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", statusCode: 403 });

    // 2. Create tokens across roles & verify DTO fields + zero tokenHash exposure
    const beforeCreateMs = Date.now();
    const ownerToken = await svc.create(ownerUser.actor, teamWs!.id, {
      name: "  Owner MCP PAT  ",
      scopes: ["resources:read", "resources:write", "resources:read"],
      expiresInDays: 14,
    });
    expect(ownerToken.token.startsWith("rv_live_")).toBe(true);
    expect(ownerToken.record).toMatchObject({
      workspaceId: teamWs!.id,
      userId: ownerUser.actor.userId,
      name: "Owner MCP PAT",
      scopes: ["resources:read", "resources:write"],
      channelHint: "mcp",
      lastUsedAt: null,
      revokedAt: null,
    });
    expect(ownerToken.record.expiresAt).not.toBeNull();
    const expectedMinExpiryMs = beforeCreateMs + 13 * 24 * 60 * 60 * 1000;
    const expectedMaxExpiryMs = Date.now() + 15 * 24 * 60 * 60 * 1000;
    const actualExpiryMs = Date.parse(ownerToken.record.expiresAt!);
    expect(actualExpiryMs).toBeGreaterThanOrEqual(expectedMinExpiryMs);
    expect(actualExpiryMs).toBeLessThanOrEqual(expectedMaxExpiryMs);
    expect("tokenHash" in ownerToken.record).toBe(false);
    expect(Object.keys(ownerToken.record)).not.toContain("tokenHash");

    const adminToken = await svc.create(adminUser.actor, teamWs!.id, {
      name: "Admin API PAT",
      scopes: ["resources:read", "workspace:admin"],
      channelHint: "api",
      expiresInDays: null,
    });
    expect(adminToken.record.expiresAt).toBeNull();
    expect("tokenHash" in adminToken.record).toBe(false);

    const editorToken = await svc.create(editorUser.actor, teamWs!.id, {
      name: "Editor Extension PAT",
      scopes: ["resources:read", "resources:write"],
      channelHint: "extension",
    });
    expect(editorToken.record.expiresAt).toBeNull();

    const viewerToken = await svc.create(viewerUser.actor, teamWs!.id, {
      name: "Viewer Read PAT",
      scopes: ["resources:read", "export:read"],
    });

    // 3. Identity metadata for session vs PAT actors
    const sessionProfile = await getCurrentActorProfile(ownerUser.actor, handle.db);
    expect(sessionProfile.apiTokenId).toBeNull();
    expect(sessionProfile.tokenWorkspaceId).toBeNull();
    expect(sessionProfile.tokenScopes).toBeNull();
    expect(sessionProfile.workspaces.map((w) => w.id)).toEqual(
      expect.arrayContaining([ownerPersonalWsId, teamWs!.id]),
    );

    const ownerPatActor = await requireActorFromHeaders(
      new Headers({
        authorization: `Bearer ${ownerToken.token}`,
        "x-rv-client": "mcp",
      }),
      { auth, db: handle.db },
    );
    const patProfile = await getCurrentActorProfile(ownerPatActor, handle.db);
    expect(patProfile.apiTokenId).toBe(ownerToken.record.id);
    expect(patProfile.tokenWorkspaceId).toBe(teamWs!.id);
    expect(patProfile.tokenScopes).toEqual(["resources:read", "resources:write"]);
    expect(patProfile.workspaces.map((w) => w.id)).toEqual([teamWs!.id]);

    // 4. Session-only enforcement: PAT actors are rejected with 403 on list, create, and revoke
    await expect(svc.list(ownerPatActor, teamWs!.id)).rejects.toMatchObject({
      code: "FORBIDDEN",
      statusCode: 403,
    });
    await expect(
      svc.create(ownerPatActor, teamWs!.id, {
        name: "Nested PAT",
        scopes: ["resources:read"],
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", statusCode: 403 });
    await expect(
      svc.revoke(ownerPatActor, teamWs!.id, viewerToken.record.id),
    ).rejects.toMatchObject({ code: "FORBIDDEN", statusCode: 403 });
    await expect(svc.revoke(ownerPatActor, teamWs!.id, ownerToken.record.id)).rejects.toMatchObject(
      { code: "FORBIDDEN", statusCode: 403 },
    );

    // 5. Visibility scoping on list + zero tokenHash exposure
    const ownerVisible = await svc.list(ownerUser.actor, teamWs!.id);
    expect(ownerVisible).toHaveLength(4);
    expect(ownerVisible.map((t) => t.id)).toEqual(
      expect.arrayContaining([
        ownerToken.record.id,
        adminToken.record.id,
        editorToken.record.id,
        viewerToken.record.id,
      ]),
    );
    for (const dto of ownerVisible) {
      expect("tokenHash" in dto).toBe(false);
      expect(Object.keys(dto)).not.toContain("tokenHash");
    }
    for (let i = 1; i < ownerVisible.length; i++) {
      expect(Date.parse(ownerVisible[i - 1]!.createdAt)).toBeGreaterThanOrEqual(
        Date.parse(ownerVisible[i]!.createdAt),
      );
    }

    const adminVisible = await svc.list(adminUser.actor, teamWs!.id);
    expect(adminVisible).toHaveLength(4);
    for (const dto of adminVisible) {
      expect("tokenHash" in dto).toBe(false);
    }

    const editorVisible = await svc.list(editorUser.actor, teamWs!.id);
    expect(editorVisible.map((t) => t.id)).toEqual([editorToken.record.id]);

    const viewerVisible = await svc.list(viewerUser.actor, teamWs!.id);
    expect(viewerVisible.map((t) => t.id)).toEqual([viewerToken.record.id]);

    // Outsider denied on list, create, and revoke
    await expect(svc.list(outsiderUser.actor, teamWs!.id)).rejects.toMatchObject({
      code: "FORBIDDEN",
      statusCode: 403,
    });
    await expect(
      svc.create(outsiderUser.actor, teamWs!.id, {
        name: "Outsider PAT",
        scopes: ["resources:read"],
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", statusCode: 403 });
    await expect(
      svc.revoke(outsiderUser.actor, teamWs!.id, viewerToken.record.id),
    ).rejects.toMatchObject({ code: "FORBIDDEN", statusCode: 403 });

    // 6. Revocation scoping & cross-workspace 404
    await expect(
      svc.revoke(viewerUser.actor, teamWs!.id, editorToken.record.id),
    ).rejects.toMatchObject({ code: "FORBIDDEN", statusCode: 403 });
    await expect(
      svc.revoke(editorUser.actor, teamWs!.id, ownerToken.record.id),
    ).rejects.toMatchObject({ code: "FORBIDDEN", statusCode: 403 });

    // Cross-workspace revoke returns 404 and leaves token active
    await expect(
      svc.revoke(ownerUser.actor, ownerPersonalWsId, viewerToken.record.id),
    ).rejects.toMatchObject({ code: "NOT_FOUND", statusCode: 404 });
    await expect(
      requireActorFromHeaders(new Headers({ authorization: `Bearer ${viewerToken.token}` }), {
        auth,
        db: handle.db,
      }),
    ).resolves.toMatchObject({ userId: viewerUser.actor.userId, authMethod: "api_token" });

    // Admin revokes viewer's token; editor revokes own token (idempotent on repeat)
    const adminRevokeResult = await svc.revoke(adminUser.actor, teamWs!.id, viewerToken.record.id);
    expect(adminRevokeResult).toEqual({ revokedId: viewerToken.record.id });
    await expect(
      requireActorFromHeaders(new Headers({ authorization: `Bearer ${viewerToken.token}` }), {
        auth,
        db: handle.db,
      }),
    ).rejects.toMatchObject({ code: "INVALID_TOKEN", statusCode: 401 });

    const editorRevokeResult = await svc.revoke(
      editorUser.actor,
      teamWs!.id,
      editorToken.record.id,
    );
    expect(editorRevokeResult).toEqual({ revokedId: editorToken.record.id });
    const afterFirstRevoke = (await svc.list(editorUser.actor, teamWs!.id))[0]!;
    expect(afterFirstRevoke.revokedAt).not.toBeNull();

    await svc.revoke(editorUser.actor, teamWs!.id, editorToken.record.id);
    const afterSecondRevoke = (await svc.list(editorUser.actor, teamWs!.id))[0]!;
    expect(afterSecondRevoke.revokedAt).toBe(afterFirstRevoke.revokedAt);

    // 7. expiresInDays persists expiresAt and expired tokens fail verification with 401
    const expiringToken = await svc.create(ownerUser.actor, teamWs!.id, {
      name: "Short-Lived PAT",
      scopes: ["resources:read"],
      expiresInDays: 1,
    });
    expect(expiringToken.record.expiresAt).not.toBeNull();
    await expect(
      requireActorFromHeaders(new Headers({ authorization: `Bearer ${expiringToken.token}` }), {
        auth,
        db: handle.db,
      }),
    ).resolves.toMatchObject({ apiTokenId: expiringToken.record.id, authMethod: "api_token" });

    // Simulate expiration by setting expiresAt in the past
    await handle.db
      .update(schema.apiTokens)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(schema.apiTokens.id, expiringToken.record.id));

    await expect(
      requireActorFromHeaders(new Headers({ authorization: `Bearer ${expiringToken.token}` }), {
        auth,
        db: handle.db,
      }),
    ).rejects.toMatchObject({ code: "INVALID_TOKEN", statusCode: 401 });
  });
});
