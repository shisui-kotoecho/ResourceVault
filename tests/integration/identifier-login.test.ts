import { ResourceService, UserProfileService } from "@rv/api";
import {
  createAuth,
  GENERIC_INVALID_CREDENTIALS_MESSAGE,
  resolveActorFromHeaders,
  signInWithIdentifier,
  WorkspaceAuthorizationService,
  type EmailMessage,
  type EmailProvider,
} from "@rv/auth";
import { parseServerEnv } from "@rv/config";
import { eq, schema } from "@rv/database";
import { createTestDatabase, type TestDatabaseHandle } from "@rv/database/testing";
import { PostgresSlidingWindowRateLimiter } from "@rv/api";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const BASE_URL = "http://127.0.0.1:3000";

function extractCookies(response: Response): string {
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

describe("Module 1 — Email or Username Login (PostgreSQL 17 Integration)", () => {
  let dbHandle: TestDatabaseHandle;
  let sentEmails: EmailMessage[];
  let auth: ReturnType<typeof createAuth>;
  let authz: WorkspaceAuthorizationService;
  let profileService: UserProfileService;
  let resourceService: ResourceService;

  beforeAll(async () => {
    dbHandle = await createTestDatabase();
    sentEmails = [];
    const emailProvider: EmailProvider = {
      name: "console",
      async send(message) {
        sentEmails.push(message);
      },
    };
    const env = parseServerEnv({
      NODE_ENV: "test",
      APP_URL: BASE_URL,
      AUTH_SECRET: "identifier-login-test-secret-key-at-least-32-chars",
      AUTH_REQUIRE_EMAIL_VERIFICATION: "false",
    });
    auth = createAuth({
      db: dbHandle.db,
      env,
      emailProvider,
      enableNextCookies: false,
    });
    authz = new WorkspaceAuthorizationService(dbHandle.db);
    profileService = new UserProfileService({ db: dbHandle.db, auth });
    resourceService = new ResourceService(dbHandle.db);
  });

  afterAll(async () => {
    await dbHandle.close();
  });

  async function signUp(payload: {
    name: string;
    email: string;
    password: string;
    username?: string;
  }) {
    return auth.handler(
      new Request(`${BASE_URL}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE_URL },
        body: JSON.stringify(payload),
      }),
    );
  }

  async function loginByIdentifier(identifier: string, password: string) {
    return signInWithIdentifier({
      identifier,
      password,
      requestUrl: `${BASE_URL}/api/auth/sign-in/identifier`,
      headers: new Headers({ origin: BASE_URL, "user-agent": "VitestIdentifierSuite/1.0" }),
      auth,
      db: dbHandle.db,
    });
  }

  it("authenticates into the exact same account via email or username with case normalization and session creation", async () => {
    const signUpRes = await signUp({
      name: "Sam Member",
      email: "Sam.Member@Example.COM",
      username: "Sam_Handle99",
      password: "StrongPassword123!",
    });
    expect(signUpRes.status).toBe(200);
    const created = (await signUpRes.json()) as { user: { id: string; email: string } };

    // Stored username is normalized lowercase
    const [dbUser] = await dbHandle.db
      .select()
      .from(schema.users)
      .where(eq(schema.users.id, created.user.id))
      .limit(1);
    expect(dbUser?.username).toBe("sam_handle99");
    expect(dbUser?.email).toBe("sam.member@example.com");

    // 1. Login via registered email (mixed case)
    const emailLogin = await loginByIdentifier("  SAM.MEMBER@EXAMPLE.COM  ", "StrongPassword123!");
    expect(emailLogin.status).toBe(200);
    const emailCookies = extractCookies(emailLogin);
    expect(emailCookies).toContain("better-auth.session_token");
    const emailActor = await resolveActorFromHeaders(new Headers({ cookie: emailCookies }), {
      auth,
      db: dbHandle.db,
    });
    expect(emailActor?.userId).toBe(created.user.id);
    expect(emailActor?.authMethod).toBe("session");

    // 2. Login via registered username (mixed case)
    const userLogin = await loginByIdentifier("  SAM_HANDLE99 ", "StrongPassword123!");
    expect(userLogin.status).toBe(200);
    const userCookies = extractCookies(userLogin);
    expect(userCookies).toContain("better-auth.session_token");
    const usernameActor = await resolveActorFromHeaders(new Headers({ cookie: userCookies }), {
      auth,
      db: dbHandle.db,
    });
    expect(usernameActor?.userId).toBe(created.user.id);
    expect(usernameActor?.email).toBe("sam.member@example.com");

    // 3. Verify no duplicate account was created and both resolve the same workspace
    const userRows = await dbHandle.db
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(eq(schema.users.email, "sam.member@example.com"));
    expect(userRows).toHaveLength(1);

    const wsEmail = await authz.listUserWorkspaces(emailActor!.userId);
    const wsUsername = await authz.listUserWorkspaces(usernameActor!.userId);
    expect(wsEmail[0]?.id).toBe(wsUsername[0]?.id);
  });

  it("returns indistinguishable generic 401 errors for wrong password, unknown email, and unknown username (anti-enumeration)", async () => {
    await signUp({
      name: "Enum Target",
      email: "enum-target@example.com",
      username: "enum_target",
      password: "CorrectPassword123!",
    });

    const wrongPassEmail = await loginByIdentifier("enum-target@example.com", "WrongPassword123!");
    const wrongPassUser = await loginByIdentifier("enum_target", "WrongPassword123!");
    const unknownEmail = await loginByIdentifier("nobody-here@example.com", "WrongPassword123!");
    const unknownUser = await loginByIdentifier("nonexistent_handle", "WrongPassword123!");

    for (const res of [wrongPassEmail, wrongPassUser, unknownEmail, unknownUser]) {
      expect(res.status).toBe(401);
      const body = (await res.json()) as { code?: string; message?: string };
      expect(body).toEqual({
        code: "INVALID_CREDENTIALS",
        message: GENERIC_INVALID_CREDENTIALS_MESSAGE,
      });
    }
  });

  it("prevents duplicate usernames case-insensitively on registration and profile update", async () => {
    const first = await signUp({
      name: "First Owner",
      email: "dup-first@example.com",
      username: "unique_coder",
      password: "Password123!",
    });
    expect(first.status).toBe(200);

    // Duplicate on signup (different case) rejected
    const second = await signUp({
      name: "Second Owner",
      email: "dup-second@example.com",
      username: "UNIQUE_CODER",
      password: "Password123!",
    });
    expect(second.status).toBeGreaterThanOrEqual(400);
    expect(second.status).toBeLessThan(500);

    // Reserved username rejected
    const reserved = await signUp({
      name: "Reserved Test",
      email: "reserved-test@example.com",
      username: "admin",
      password: "Password123!",
    });
    expect(reserved.status).toBe(400);

    // Existing account without username registers cleanly and cannot claim an already-taken username via profile
    const third = await signUp({
      name: "Third Owner",
      email: "dup-third@example.com",
      password: "Password123!",
    });
    expect(third.status).toBe(200);
    const thirdCookie = extractCookies(third);
    const thirdActor = await resolveActorFromHeaders(new Headers({ cookie: thirdCookie }), {
      auth,
      db: dbHandle.db,
    });
    expect(thirdActor).not.toBeNull();

    await expect(
      profileService.updateProfile(thirdActor!, { username: "UNIQUE_CODER" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("preserves existing accounts without usernames, allows adding a username later, and enforces workspace isolation", async () => {
    // Account A created without username (simulating pre-migration account)
    const legacyRes = await signUp({
      name: "Legacy Account",
      email: "legacy-user@example.com",
      password: "LegacyPassword123!",
    });
    expect(legacyRes.status).toBe(200);

    // Account B created with username
    const userBRes = await signUp({
      name: "User B",
      email: "iso-user-b@example.com",
      username: "isolated_b",
      password: "PasswordB123!",
    });
    expect(userBRes.status).toBe(200);

    // Legacy user signs in with email
    const legacyLogin = await loginByIdentifier("legacy-user@example.com", "LegacyPassword123!");
    expect(legacyLogin.status).toBe(200);
    const legacyActor = await resolveActorFromHeaders(
      new Headers({ cookie: extractCookies(legacyLogin) }),
      { auth, db: dbHandle.db },
    );
    expect(legacyActor).not.toBeNull();

    const initialProfile = await profileService.getProfile(legacyActor!);
    expect(initialProfile.username).toBeNull();

    // Legacy user sets a username in profile -> can now sign in via username too!
    const updatedProfile = await profileService.updateProfile(legacyActor!, {
      username: "legacy_handle",
    });
    expect(updatedProfile.username).toBe("legacy_handle");

    const loginViaNewUsername = await loginByIdentifier("LEGACY_HANDLE", "LegacyPassword123!");
    expect(loginViaNewUsername.status).toBe(200);
    const actorViaUsername = await resolveActorFromHeaders(
      new Headers({ cookie: extractCookies(loginViaNewUsername) }),
      { auth, db: dbHandle.db },
    );
    expect(actorViaUsername?.userId).toBe(legacyActor!.userId);

    // Workspace isolation: User B logged in via username cannot access Legacy Account's workspace
    const userBLogin = await loginByIdentifier("isolated_b", "PasswordB123!");
    expect(userBLogin.status).toBe(200);
    const actorB = await resolveActorFromHeaders(
      new Headers({ cookie: extractCookies(userBLogin) }),
      { auth, db: dbHandle.db },
    );

    const legacyWorkspaces = await authz.listUserWorkspaces(legacyActor!.userId);
    const wsA = legacyWorkspaces[0]!.id;
    const saved = await resourceService.create(actorViaUsername!, wsA, {
      title: "Private Note A",
      url: "https://example.com/private-a",
      resourceTypeSlug: "bookmark",
    });
    expect(saved.title).toBe("Private Note A");

    await expect(resourceService.getById(actorB!, wsA, saved.id)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("enforces PostgreSQL sliding-window rate limiting on brute-force identifier login attempts", async () => {
    const limiter = new PostgresSlidingWindowRateLimiter({ db: dbHandle.db });
    const key = `auth-identifier-test:${Date.now()}`;
    const policy = { name: "auth", maxRequests: 3, windowMs: 60_000 };

    for (let i = 0; i < policy.maxRequests; i += 1) {
      const check = await limiter.consume(key, policy);
      expect(check.allowed).toBe(true);
    }
    const blocked = await limiter.consume(key, policy);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
  });
});
