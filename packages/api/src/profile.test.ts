import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createAuth, type EmailMessage, type EmailProvider } from "@rv/auth";
import { parseServerEnv } from "@rv/config";
import { eq, schema } from "@rv/database";
import { createTestDatabase, type TestDatabaseHandle } from "@rv/database/testing";
import { inspectAvatarImageMagicBytes, LocalStorageProvider } from "@rv/storage";
import type { ActorContext } from "@rv/types";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseStoredUserAvatar, UserProfileService } from "./profile";

const VALID_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
  0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
]);

const VALID_JPEG_BYTES = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
]);
const VALID_WEBP_BYTES = Buffer.from("RIFF\x18\x00\x00\x00WEBPVP8 \x0c\x00\x00\x00", "latin1");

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

describe("Avatar Image Magic-Byte Validation", () => {
  it("accepts valid JPEG, PNG, and WebP images with matching extension and MIME", () => {
    expect(inspectAvatarImageMagicBytes(VALID_PNG_BYTES, "avatar.png", "image/png")).toEqual({
      mimeType: "image/png",
      extension: ".png",
    });
    expect(inspectAvatarImageMagicBytes(VALID_JPEG_BYTES, "photo.jpeg", "image/jpeg")).toEqual({
      mimeType: "image/jpeg",
      extension: ".jpg",
    });
    expect(inspectAvatarImageMagicBytes(VALID_WEBP_BYTES, "pic.webp", "image/webp")).toEqual({
      mimeType: "image/webp",
      extension: ".webp",
    });
  });

  it("rejects SVG, spoofed HTML/PNG, mismatched extension/signature, and executables", () => {
    expect(() =>
      inspectAvatarImageMagicBytes(
        Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'),
        "icon.svg",
        "image/svg+xml",
      ),
    ).toThrow(/extension|mime/i);

    expect(() =>
      inspectAvatarImageMagicBytes(
        Buffer.from("<html><script>alert(1)</script></html>"),
        "evil.png",
        "image/png",
      ),
    ).toThrow();

    // PNG bytes claiming to be .jpg -> signature mismatch
    expect(() =>
      inspectAvatarImageMagicBytes(VALID_PNG_BYTES, "mismatch.jpg", "image/jpeg"),
    ).toThrow(/signature does not match/i);

    // PE executable claiming .png
    expect(() =>
      inspectAvatarImageMagicBytes(Buffer.from([0x4d, 0x5a, 0x90, 0x00]), "bad.png", "image/png"),
    ).toThrow(/executable/i);

    // JPEG header polyglot containing <script
    const polyglot = Buffer.concat([VALID_JPEG_BYTES, Buffer.from("<script>alert(1)</script>")]);
    expect(() => inspectAvatarImageMagicBytes(polyglot, "poly.jpg", "image/jpeg")).toThrow(
      /active markup/i,
    );
  });
});

describe("UserProfileService — Profile, Avatars, Ownership & Email Change Verification", () => {
  let dbHandle: TestDatabaseHandle;
  let storageDir: string;
  let storage: LocalStorageProvider;
  let sentEmails: EmailMessage[];
  let auth: ReturnType<typeof createAuth>;
  let service: UserProfileService;

  beforeAll(async () => {
    dbHandle = await createTestDatabase();
    storageDir = mkdtempSync(path.join(tmpdir(), "rv-profile-test-"));
    storage = new LocalStorageProvider({ rootDir: storageDir });
    sentEmails = [];
    const emailProvider: EmailProvider = {
      name: "console",
      async send(message) {
        sentEmails.push(message);
      },
    };
    const env = parseServerEnv({
      NODE_ENV: "test",
      APP_URL: "http://127.0.0.1:3000",
      AUTH_SECRET: "profile-test-secret-key-at-least-32-characters-long",
      AUTH_REQUIRE_EMAIL_VERIFICATION: "false",
    });
    auth = createAuth({
      db: dbHandle.db,
      env,
      emailProvider,
      enableNextCookies: false,
    });
    service = new UserProfileService({
      db: dbHandle.db,
      storage,
      auth,
    });
  });

  afterAll(async () => {
    await dbHandle.close();
    rmSync(storageDir, { recursive: true, force: true });
  });

  async function signUpSessionUser(name: string, email: string) {
    const res = await auth.handler(
      new Request("http://127.0.0.1:3000/api/auth/sign-up/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://127.0.0.1:3000",
        },
        body: JSON.stringify({ name, email, password: "ProfilePassword123!" }),
      }),
    );
    expect(res.status).toBe(200);
    const cookie = extractCookies(res);
    const body = (await res.json()) as { user: { id: string; email: string; name: string } };
    const actor: ActorContext = {
      userId: body.user.id,
      email: body.user.email,
      authMethod: "session",
      channel: "web",
    };
    return { actor, cookie, headers: new Headers({ cookie, origin: "http://127.0.0.1:3000" }) };
  }

  it("manages profile display name, built-in presets, custom avatar upload/replacement/deletion, and strict ownership", async () => {
    const userA = await signUpSessionUser("Alice Profile", "alice-profile@example.com");
    const userB = await signUpSessionUser("Bob Profile", "bob-profile@example.com");

    // 1. Default profile has avatarType='none' and exposes zero private paths
    const initial = await service.getProfile(userA.actor);
    expect(initial.name).toBe("Alice Profile");
    expect(initial.email).toBe("alice-profile@example.com");
    expect(initial.avatarType).toBe("none");
    expect(initial.avatarUrl).toBeNull();
    expect(JSON.stringify(initial)).not.toContain(storageDir);

    // 2. Edit display name + select built-in preset
    const withPreset = await service.updateProfile(userA.actor, {
      name: "Alice Renamed",
      avatarPresetId: "cyan-wave",
    });
    expect(withPreset.name).toBe("Alice Renamed");
    expect(withPreset.avatarType).toBe("preset");
    expect(withPreset.avatarPresetId).toBe("cyan-wave");
    expect(withPreset.avatarUrl).toBeNull();

    // 3. Upload custom PNG avatar -> stored under users/<userId>/avatars/<random>.png
    const uploaded1 = await service.uploadAvatar(userA.actor, {
      filename: "../../evil-path/avatar.png",
      mimeType: "image/png",
      payload: VALID_PNG_BYTES,
    });
    expect(uploaded1.avatarType).toBe("upload");
    expect(uploaded1.avatarPresetId).toBeNull();
    expect(uploaded1.avatarUrl).toMatch(/^\/api\/v1\/profile\/avatar\?v=[a-f0-9]{16}$/);

    const avatarDirA = path.join(storageDir, "users", userA.actor.userId, "avatars");
    const filesAfterFirst = readdirSync(avatarDirA);
    expect(filesAfterFirst).toHaveLength(1);
    expect(filesAfterFirst[0]).toMatch(/^[a-f0-9]{32}\.png$/);

    // Owner can stream avatar with hardened sandbox headers
    const owned = await service.getOwnedAvatar(userA.actor);
    owned.object.stream.destroy();
    expect(owned.headers["Content-Type"]).toBe("image/png");
    expect(owned.headers["Content-Security-Policy"]).toBe("default-src 'none'; sandbox");
    expect(owned.headers["X-Content-Type-Options"]).toBe("nosniff");
    expect(owned.headers["Cross-Origin-Resource-Policy"]).toBe("same-origin");

    // User B cannot access User A's avatar (strict user ownership)
    await expect(service.getOwnedAvatar(userB.actor)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });

    // 4. Replace avatar with WebP -> old PNG file is safely deleted on disk
    const uploaded2 = await service.uploadAvatar(userA.actor, {
      filename: "new-face.webp",
      mimeType: "image/webp",
      payload: VALID_WEBP_BYTES,
    });
    expect(uploaded2.avatarType).toBe("upload");
    expect(uploaded2.avatarUrl).not.toBe(uploaded1.avatarUrl);

    const filesAfterReplace = readdirSync(avatarDirA);
    expect(filesAfterReplace).toHaveLength(1);
    expect(filesAfterReplace[0]).toMatch(/^[a-f0-9]{32}\.webp$/);
    expect(filesAfterReplace[0]).not.toBe(filesAfterFirst[0]);

    // 5. Remove avatar -> clears DB image and removes disk file
    const removed = await service.removeAvatar(userA.actor);
    expect(removed.avatarType).toBe("none");
    expect(removed.avatarUrl).toBeNull();
    expect(readdirSync(avatarDirA)).toHaveLength(0);

    // 6. API tokens (PATs) are forbidden from modifying account profile or avatars
    const patActor: ActorContext = {
      ...userA.actor,
      authMethod: "api_token",
      channel: "api_token",
    };
    await expect(service.updateProfile(patActor, { name: "PAT Hijack" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      service.uploadAvatar(patActor, {
        filename: "pat.png",
        mimeType: "image/png",
        payload: VALID_PNG_BYTES,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // 7. Reject path-traversal values if ever found in raw users.image
    expect(parseStoredUserAvatar("avatar:../../etc/passwd").avatarType).toBe("none");
    expect(parseStoredUserAvatar("https://evil.example/tracker.png").avatarType).toBe("none");

    // 8. Audit logs recorded for profile mutations
    const logs = await dbHandle.db
      .select({ action: schema.auditLogs.action })
      .from(schema.auditLogs)
      .where(eq(schema.auditLogs.actorUserId, userA.actor.userId));
    const actions = logs.map((l) => l.action);
    expect(actions).toContain("profile.avatar_preset_selected");
    expect(actions).toContain("profile.avatar_uploaded");
    expect(actions).toContain("profile.avatar_removed");
  });

  it("enforces verified email change flow without mutating email before verification link is completed", async () => {
    const user = await signUpSessionUser("Email Changer", "old-email@example.com");
    await signUpSessionUser("Other User", "taken-email@example.com");

    // Reject same email & already-taken email
    await expect(
      service.requestEmailChange(user.actor, { newEmail: "old-email@example.com" }, user.headers),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(
      service.requestEmailChange(user.actor, { newEmail: "taken-email@example.com" }, user.headers),
    ).rejects.toMatchObject({ code: "CONFLICT" });

    sentEmails.length = 0;

    // Request valid email change -> dispatches verification link, email stays unchanged until verified
    const changeReq = await service.requestEmailChange(
      user.actor,
      { newEmail: "new-verified-email@example.com" },
      user.headers,
    );
    expect(changeReq.verificationSent).toBe(true);
    expect(changeReq.requestedEmail).toBe("new-verified-email@example.com");

    const beforeVerify = await service.getProfile(user.actor);
    expect(beforeVerify.email).toBe("old-email@example.com");

    const verifyMail = sentEmails.find((m) => m.text.includes("http://127.0.0.1:3000/api/auth/"));
    expect(verifyMail).toBeDefined();

    const urlMatch = verifyMail?.text.match(/https?:\/\/[^\s]+/);
    expect(urlMatch?.[0]).toBeTruthy();

    // Open verification link via Better Auth handler
    const verifyRes = await auth.handler(
      new Request(urlMatch![0], {
        method: "GET",
        headers: user.headers,
      }),
    );
    expect(verifyRes.status).toBeLessThan(400);

    const afterVerify = await service.getProfile(user.actor);
    expect(afterVerify.email).toBe("new-verified-email@example.com");
  });

  it("rejects invalid, empty, and oversized avatar uploads without mutating profile or writing files", async () => {
    const user = await signUpSessionUser("Upload Guard", "upload-guard@example.com");

    // Empty file rejected
    await expect(
      service.uploadAvatar(user.actor, {
        filename: "empty.png",
        mimeType: "image/png",
        payload: Buffer.alloc(0),
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    // Oversized valid PNG (> 2 MiB default UPLOAD_MAX_AVATAR_BYTES) rejected with PAYLOAD_TOO_LARGE (413)
    const oversizedPng = Buffer.concat([
      VALID_PNG_BYTES,
      Buffer.alloc(2 * 1024 * 1024 + 4096, 0x00),
    ]);
    await expect(
      service.uploadAvatar(user.actor, {
        filename: "too-big.png",
        mimeType: "image/png",
        payload: oversizedPng,
      }),
    ).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE" });

    // Spoofed HTML claiming PNG rejected
    await expect(
      service.uploadAvatar(user.actor, {
        filename: "spoof.png",
        mimeType: "image/png",
        payload: Buffer.from("<html><script>alert(1)</script></html>", "utf8"),
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    // SVG rejected
    await expect(
      service.uploadAvatar(user.actor, {
        filename: "icon.svg",
        mimeType: "image/svg+xml",
        payload: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>', "utf8"),
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    // Profile remains at default state and no files were persisted
    const profile = await service.getProfile(user.actor);
    expect(profile.avatarType).toBe("none");
    expect(profile.avatarUrl).toBeNull();
    const avatarDir = path.join(storageDir, "users", user.actor.userId, "avatars");
    expect(() => readdirSync(avatarDir)).toThrow();
  });

  it("verifies default avatar transitions, preset cleanup of prior uploads, and cross-user/PAT isolation", async () => {
    const userA = await signUpSessionUser("Default Avatar A", "default-a@example.com");
    const userB = await signUpSessionUser("Default Avatar B", "default-b@example.com");

    // 1. Default avatar behavior for newly registered user
    const defaultA = await service.getProfile(userA.actor);
    expect(defaultA.avatarType).toBe("none");
    expect(defaultA.avatarPresetId).toBeNull();
    expect(defaultA.avatarUrl).toBeNull();
    await expect(service.getOwnedAvatar(userA.actor)).rejects.toMatchObject({ code: "NOT_FOUND" });

    // 2. Upload JPEG avatar, then switch directly to a built-in preset -> previous file cleaned up
    const uploadedJpeg = await service.uploadAvatar(userA.actor, {
      filename: "photo.jpg",
      mimeType: "image/jpeg",
      payload: VALID_JPEG_BYTES,
    });
    expect(uploadedJpeg.avatarType).toBe("upload");
    const avatarDirA = path.join(storageDir, "users", userA.actor.userId, "avatars");
    expect(readdirSync(avatarDirA)).toHaveLength(1);

    const switchedToPreset = await service.updateProfile(userA.actor, {
      avatarPresetId: "emerald-grid",
    });
    expect(switchedToPreset.avatarType).toBe("preset");
    expect(switchedToPreset.avatarPresetId).toBe("emerald-grid");
    expect(switchedToPreset.avatarUrl).toBeNull();
    expect(readdirSync(avatarDirA)).toHaveLength(0);

    // 3. Removing preset avatar restores default behavior (avatarType='none')
    const resetToDefault = await service.removeAvatar(userA.actor);
    expect(resetToDefault.avatarType).toBe("none");
    expect(resetToDefault.avatarPresetId).toBeNull();
    expect(resetToDefault.avatarUrl).toBeNull();

    // 4. Re-upload for User A and verify User B mutations never affect User A, and PATs are blocked on all endpoints
    await service.uploadAvatar(userA.actor, {
      filename: "a-face.png",
      mimeType: "image/png",
      payload: VALID_PNG_BYTES,
    });
    await service.updateProfile(userB.actor, { name: "Bob Only", avatarPresetId: "rose-pulse" });
    await service.removeAvatar(userB.actor);

    const stillA = await service.getProfile(userA.actor);
    expect(stillA.name).toBe("Default Avatar A");
    expect(stillA.avatarType).toBe("upload");
    expect(readdirSync(avatarDirA)).toHaveLength(1);

    const patActor: ActorContext = {
      ...userA.actor,
      authMethod: "api_token",
      channel: "api_token",
    };
    await expect(service.updateProfile(patActor, { name: "PAT Hijack" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      service.uploadAvatar(patActor, {
        filename: "pat.png",
        mimeType: "image/png",
        payload: VALID_PNG_BYTES,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(service.removeAvatar(patActor)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      service.requestEmailChange(patActor, { newEmail: "pat-hijack@example.com" }, userA.headers),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    // User B still cannot fetch User A's uploaded avatar
    await expect(service.getOwnedAvatar(userB.actor)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
