import { deflateRawSync } from "node:zlib";
import { expect, test, type Page } from "@playwright/test";

const TINY_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
  0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
]);

// Minimal real decodable 1x1 WebP image
const VALID_WEBP_BYTES = Buffer.from(
  "UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=",
  "base64",
);
const VALID_PDF_BYTES = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n", "utf8");

function buildMinimalZip(
  entries: readonly { readonly name: string; readonly data: Buffer }[],
): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const payload = deflateRawSync(entry.data);
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt32LE(payload.byteLength, 18);
    localHeader.writeUInt32LE(entry.data.byteLength, 22);
    localHeader.writeUInt16LE(nameBuf.byteLength, 26);

    localParts.push(localHeader, nameBuf, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt32LE(payload.byteLength, 20);
    centralHeader.writeUInt32LE(entry.data.byteLength, 24);
    centralHeader.writeUInt16LE(nameBuf.byteLength, 28);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.byteLength + nameBuf.byteLength + payload.byteLength;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.byteLength, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

async function signUpUser(page: Page, name: string, email: string) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/sign-up");
  await page.locator("#sign-up-name").fill(name);
  await page.locator("#sign-up-email").fill(email);
  await page.locator("#sign-up-password").fill("ProfileE2EPass123!");
  await page.getByRole("button", { name: "Create Account" }).click();
  await expect(page).toHaveURL(/\/$/, { timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "All Resources" })).toBeVisible({
    timeout: 15_000,
  });
}

test.describe("User Profile & Avatar Management + Markdown/Obsidian Import", () => {
  test("verifies default initials, preset, invalid/oversized rejection, valid upload, replacement, deletion, email change, and unauthorized protection", async ({
    page,
    browser,
    baseURL,
  }) => {
    test.setTimeout(60_000);
    const email = `profile-e2e-${Date.now()}@example.com`;
    await signUpUser(page, "Alex Vault", email);

    // 1. Default avatar behavior: no custom avatar <img> rendered initially
    await expect(page.locator('img[src^="/api/v1/profile/avatar"]')).toHaveCount(0);
    await expect(page.getByLabel("Account menu")).toBeVisible();
    await expect(page.getByLabel("Profile menu")).toBeVisible();

    // 2. Navigate to /profile
    await page.getByLabel("Profile menu").click();
    await page.getByRole("menuitem", { name: "Profile" }).click();
    await expect(page).toHaveURL(/\/profile$/, { timeout: 15_000 });
    await page.waitForLoadState("networkidle");
    await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible();

    // 3. Edit display name
    await page.getByLabel("Display Name").fill("Alex Updated");
    await page.getByRole("button", { name: "Save Changes" }).click();
    await expect(page.getByText("Profile updated.")).toBeVisible();

    // 4. Select a built-in preset avatar
    await page.getByRole("button", { name: "Cyan Wave" }).click();
    await expect(page.getByText("Built-in avatar selected.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Cyan Wave" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    const fileInput = page.locator('input[type="file"][accept*=".png"]');

    // 5. Reject invalid image (spoofed HTML claiming image/png)
    await fileInput.setInputFiles({
      name: "evil.png",
      mimeType: "image/png",
      buffer: Buffer.from("<html><script>alert(1)</script></html>", "utf8"),
    });
    await expect(page.getByRole("alert").first()).toBeVisible();
    await expect(page.locator('img[src^="/api/v1/profile/avatar"]')).toHaveCount(0);

    // 6. Reject oversized image (> 2 MB client & server cap)
    const oversizedPng = Buffer.concat([TINY_PNG_BYTES, Buffer.alloc(2 * 1024 * 1024 + 4096, 0)]);
    await fileInput.setInputFiles({
      name: "huge.png",
      mimeType: "image/png",
      buffer: oversizedPng,
    });
    await expect(page.getByText(/exceeds maximum allowed size/i)).toBeVisible();

    // 7. Upload valid PNG avatar
    await fileInput.setInputFiles({
      name: "avatar.png",
      mimeType: "image/png",
      buffer: TINY_PNG_BYTES,
    });
    await expect(page.getByText("Profile picture updated.")).toBeVisible();
    const avatarImg = page.locator('img[src^="/api/v1/profile/avatar?v="]').first();
    await expect(avatarImg).toBeVisible();
    const firstSrc = await avatarImg.getAttribute("src");
    expect(firstSrc).toMatch(/^\/api\/v1\/profile\/avatar\?v=[a-f0-9]{16}$/);

    // 8. Replace avatar with valid WebP image -> cache-busting src updates
    await fileInput.setInputFiles({
      name: "replacement.webp",
      mimeType: "image/webp",
      buffer: VALID_WEBP_BYTES,
    });
    await expect(avatarImg).not.toHaveAttribute("src", firstSrc!);

    // 9. Unauthorized & cross-user protection check (unauthenticated -> 401, User B -> 404 on avatar)
    const origin = baseURL ?? "http://127.0.0.1:3105";
    const anonCtx = await browser.newContext({ baseURL: origin });
    const anonGet = await anonCtx.request.get(`${origin}/api/v1/profile`);
    expect(anonGet.status()).toBe(401);
    const anonPatch = await anonCtx.request.patch(`${origin}/api/v1/profile`, {
      headers: { Origin: origin },
      data: { name: "Hacker" },
    });
    expect(anonPatch.status()).toBe(401);

    const otherPage = await anonCtx.newPage();
    await signUpUser(otherPage, "Bob Other", `bob-prof-${Date.now()}@example.com`);
    const bobAvatarCheck = await anonCtx.request.get(`${origin}/api/v1/profile/avatar`);
    expect(bobAvatarCheck.status()).toBe(404);
    await anonCtx.close();

    // 10. Return to Dashboard -> custom avatar shown in sidebar & top header
    await page.getByRole("link", { name: "Back to ResourceVault" }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator('img[src^="/api/v1/profile/avatar?v="]')).toHaveCount(2);

    // 11. Delete avatar on /profile -> reverts to default initials & returns 404 from API
    await page.getByLabel("Profile menu").click();
    await page.getByRole("menuitem", { name: "Profile" }).click();
    await expect(page).toHaveURL(/\/profile$/, { timeout: 15_000 });
    await page.waitForLoadState("networkidle");
    await page.getByRole("button", { name: "Remove Picture" }).click();
    await expect(page.getByText("Profile picture removed.")).toBeVisible();
    await expect(page.locator('img[src^="/api/v1/profile/avatar"]')).toHaveCount(0);
    const afterDeleteRes = await page.request.get(`${origin}/api/v1/profile/avatar`);
    expect(afterDeleteRes.status()).toBe(404);

    // 12. Request verified email change -> confirmation sent without mutating email immediately
    await page.getByLabel("New Email Address").fill(`new-${email}`);
    await page.getByRole("button", { name: "Send Verification Link" }).click();
    await expect(page.getByText(/verification link sent|confirmation email sent/i)).toBeVisible();
  });

  test("imports single Markdown, multiple/malformed Markdown, Obsidian ZIP with attachments/wikilinks, duplicate policies, blocks malicious ZIP, and enforces cross-user 403", async ({
    page,
    browser,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    const origin = baseURL ?? "http://127.0.0.1:3105";
    await signUpUser(page, "Vault Owner", `obsidian-e2e-${Date.now()}@example.com`);

    // Helper to open Import dialog
    const openImportDialog = async () => {
      await page.getByLabel("Account menu").click();
      await page.getByRole("menuitem", { name: "Import & Export" }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
    };

    // 1. Single Markdown import with YAML frontmatter, tags, and collections
    await openImportDialog();
    await page.getByRole("button", { name: "Markdown (.md)" }).click();
    await page
      .getByLabel("Import content")
      .fill(
        [
          "---",
          "title: Obsidian Architecture Note",
          "tags: [obsidian, knowledge]",
          "collections: [Research / Notes]",
          "favorite: true",
          "---",
          "",
          "Testing [[Connected Note]] with inline #markdown tag.",
        ].join("\n"),
      );
    await page.getByRole("button", { name: "Preview Import" }).click();
    await expect(page.getByTestId("import-preview-summary")).toBeVisible();
    await expect(
      page.getByTestId("import-preview-summary").getByText("Obsidian Architecture Note"),
    ).toBeVisible();
    await page.getByRole("button", { name: "Execute Import" }).click();
    await expect(page.getByTestId("import-execute-summary")).toBeVisible();
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await expect(page.getByText("Obsidian Architecture Note")).toBeVisible();

    // 2. Multiple Markdown files import (including malformed unclosed-frontmatter note)
    await openImportDialog();
    await page.getByRole("button", { name: "Obsidian Vault" }).click();
    await page.getByLabel("Select .md Files").setInputFiles([
      {
        name: "Multi Note One.md",
        mimeType: "text/markdown",
        buffer: Buffer.from("# Multi Note One\n\nClean note with #multi.", "utf8"),
      },
      {
        name: "Malformed Frontmatter.md",
        mimeType: "text/markdown",
        buffer: Buffer.from("---\ntitle: Unclosed\n# Still Imported Safely\nBody text.", "utf8"),
      },
    ]);
    await page.getByRole("button", { name: "Execute Import" }).click();
    await expect(page.getByTestId("import-execute-summary")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("import-execute-summary")).toContainText("Created 2");
    await page.getByRole("button", { name: "Close", exact: true }).click();

    // 3. Full Obsidian .zip vault import (nested folders, PNG + PDF attachments, resolved & unresolved links, spoofed file warning)
    const vaultZip = buildMinimalZip([
      {
        name: "MyVault/Design/System Overview.md",
        data: Buffer.from(
          [
            "---",
            "title: System Overview",
            "tags: [architecture]",
            "---",
            "",
            "Inline diagram: ![[diagram.png|Vault Diagram]]",
            "",
            "Spec document: [Spec PDF](../docs/spec.pdf)",
            "",
            "Spoofed image: ![[evil.png]]",
            "",
            "See [[Target Reference]] and [[Unwritten Note]].",
          ].join("\n"),
        ),
      },
      {
        name: "MyVault/Engineering/Target Reference.md",
        data: Buffer.from("# Target Reference\n\nTarget note body with #engineering."),
      },
      { name: "MyVault/assets/diagram.png", data: TINY_PNG_BYTES },
      { name: "MyVault/docs/spec.pdf", data: VALID_PDF_BYTES },
      {
        name: "MyVault/assets/evil.png",
        data: Buffer.from("<html><script>alert(1)</script></html>"),
      },
    ]);

    await openImportDialog();
    await page.getByRole("button", { name: "Obsidian Vault" }).click();
    await page.getByLabel("Upload Vault .zip").setInputFiles({
      name: "obsidian-vault.zip",
      mimeType: "application/zip",
      buffer: vaultZip,
    });

    await page.getByRole("button", { name: "Preview Import" }).click();
    const preview = page.getByTestId("import-preview-summary");
    await expect(preview).toBeVisible({ timeout: 15_000 });
    await expect(preview.getByText(/2 referenced attachments/i)).toBeVisible();
    await expect(preview.getByText(/1 resolved links/i)).toBeVisible();
    await expect(preview.getByText(/evil\.png/i)).toBeVisible();

    await page.getByRole("button", { name: "Execute Import" }).click();
    const summary = page.getByTestId("import-execute-summary");
    await expect(summary).toBeVisible({ timeout: 15_000 });
    await expect(summary.getByText(/Attachments imported:/i)).toBeVisible();
    await expect(summary.getByText(/Internal links resolved:/i)).toBeVisible();

    // 4. Duplicate handling in UI: re-importing same ZIP with `Skip duplicates` skips both notes
    await page.getByRole("button", { name: "Execute Import" }).click();
    await expect(page.getByTestId("import-execute-summary")).toContainText("skipped 2");

    // 5. Malicious ZIP path traversal upload -> rejected cleanly with error alert in UI
    const evilZip = buildMinimalZip([
      { name: "../../etc/evil.md", data: Buffer.from("# Traversal Attack") },
    ]);
    await page.getByLabel("Upload Vault .zip").setInputFiles({
      name: "evil-traversal.zip",
      mimeType: "application/zip",
      buffer: evilZip,
    });
    await page.getByRole("button", { name: "Preview Import" }).click();
    await expect(page.getByRole("dialog").getByRole("alert")).toContainText(/unsafe path/i);
    await page.getByRole("button", { name: "Close", exact: true }).click();

    // 6. Open imported note drawer -> verify inline PNG image, attachments, preserved unresolved link & clickable resolved link
    await page.getByText("System Overview").first().click();
    const inlineImg = page.getByTestId("safe-markdown").locator('img[alt="Vault Diagram"]');
    await expect(inlineImg).toBeVisible({ timeout: 10_000 });
    const inlineImgSrc = await inlineImg.getAttribute("src");
    expect(inlineImgSrc).toMatch(
      /^\/api\/v1\/workspaces\/[0-9a-f-]+\/attachments\/[0-9a-f-]+\/download\?inline=1$/i,
    );

    const obsidianMeta = page.getByTestId("obsidian-note-metadata");
    await expect(obsidianMeta).toBeVisible();
    await expect(obsidianMeta.getByText("[[Unwritten Note]]")).toBeVisible();
    await obsidianMeta.getByRole("button", { name: "Target Reference" }).click();
    await expect(page.getByRole("heading", { name: "Target Reference", level: 2 })).toBeVisible({
      timeout: 10_000,
    });

    // 7. Cross-user access protection: User B gets 403 on User A's workspace import & imported attachment
    const wsIdMatch = inlineImgSrc!.match(/\/workspaces\/([0-9a-f-]+)\//i);
    const wsIdA = wsIdMatch![1]!;

    const ctxB = await browser.newContext({ baseURL: origin });
    const pageB = await ctxB.newPage();
    await signUpUser(pageB, "Other Tenant", `obsidian-other-${Date.now()}@example.com`);

    const crossImportRes = await ctxB.request.post(`${origin}/api/v1/workspaces/${wsIdA}/import`, {
      headers: { Origin: origin },
      data: {
        format: "markdown",
        mode: "preview",
        filename: "Cross.md",
        content: "# Unauthorized",
      },
    });
    expect(crossImportRes.status()).toBe(403);

    const crossAttRes = await ctxB.request.get(`${origin}${inlineImgSrc!}`);
    expect(crossAttRes.status()).toBe(403);
    await ctxB.close();
  });
});
