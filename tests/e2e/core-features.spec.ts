import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const SCREENSHOT_DIR =
  process.env.RV_SCREENSHOT_DIR ?? path.resolve(process.cwd(), "test-results/visual-validation");

function uniqueEmail(prefix: string): string {
  const nonce = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return `${prefix}-${nonce}@example.com`;
}

async function signUpViaUi(page: Page, name: string, email: string, password: string) {
  await page.goto("/sign-up");
  await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();
  await page.locator("#sign-up-name").fill(name);
  await page.locator("#sign-up-email").fill(email);
  await page.locator("#sign-up-password").fill(password);
  await page.getByRole("button", { name: "Create Account" }).click();
  await expect(page).toHaveURL(/\/$/, { timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "All Resources" })).toBeVisible({
    timeout: 15_000,
  });
}

test.describe("ResourceVault Live Authenticated Core Features & Multi-User Isolation E2E", () => {
  test("User A completes full authenticated CRUD, FTS search, sort/filter, lifecycle, import/export, persistence reload, and responsive visual checks", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });

    const emailA = uniqueEmail("user-a");
    await signUpViaUi(page, "User Alpha", emailA, "AlphaVaultPass123!");

    // Newly registered account starts with empty Personal Workspace
    await expect(page.getByRole("heading", { name: "Your vault is empty" })).toBeVisible({
      timeout: 15_000,
    });

    const sidebar = page.getByLabel("Workspace sidebar");

    // 1. Create a Collection ("Engineering")
    await sidebar.getByLabel("New collection").click();
    const colDialog = page.getByRole("dialog");
    await expect(colDialog.getByRole("heading", { name: "New Collection" })).toBeVisible();
    await colDialog.getByPlaceholder("e.g. AI Research").fill("Engineering");
    await colDialog.getByLabel("Code2").click();
    await colDialog.getByRole("button", { name: "Create Collection" }).click();
    await expect(sidebar.getByText("Engineering")).toBeVisible();

    // 2. Create a Tag ("PostgreSQL") via sidebar +
    await sidebar.getByLabel("New tag").click();
    const tagDialog = page.getByRole("dialog");
    await expect(tagDialog.getByRole("heading", { name: "Tags" })).toBeVisible();
    await tagDialog.getByPlaceholder("e.g. Postgres, Design System").fill("PostgreSQL");
    await tagDialog.getByRole("button", { name: "Create Tag" }).click();
    await expect(tagDialog.getByText("Workspace Tags (1)")).toBeVisible();
    await tagDialog.getByRole("button", { name: "Done" }).click();
    await expect(sidebar.getByText("PostgreSQL")).toBeVisible();

    // 3. Create Resource #1 with Documentation type, collection, existing tag, AND inline new tag
    await page.locator("header").getByRole("button", { name: "Add Resource" }).click();
    const resDialog = page.getByRole("dialog");
    await expect(resDialog.getByRole("heading", { name: "Add Resource" })).toBeVisible();
    await resDialog.getByPlaceholder("e.g. Drizzle ORM Docs").fill("PostgreSQL Full-Text Search");
    await resDialog.getByLabel("Resource Type").selectOption("documentation");
    await resDialog
      .getByPlaceholder("https://example.com")
      .fill("https://www.postgresql.org/docs/current/textsearch.html");
    await resDialog
      .getByPlaceholder("Short summary shown on the resource card...")
      .fill("Official guide to native weighted tsvector indexing and trigram search.");
    await resDialog
      .getByPlaceholder("Personal notes, highlights, or takeaways...")
      .fill("Zero external search service needed.");
    await resDialog.getByRole("button", { name: "Engineering" }).click();
    await resDialog.getByRole("button", { name: "PostgreSQL" }).click();
    // Create inline tag "Self-Hosted"
    await resDialog.getByLabel("New tag name").fill("Self-Hosted");
    await resDialog.getByRole("button", { name: "Add", exact: true }).click();
    await expect(resDialog.getByRole("button", { name: "Self-Hosted" })).toBeVisible();
    await resDialog.getByRole("button", { name: "Add Resource" }).click();

    await expect(page.getByTestId("resource-card")).toHaveCount(1);
    await expect(page.getByRole("heading", { name: "PostgreSQL Full-Text Search" })).toBeVisible();

    // 4. Create Resource #2 ("Drizzle ORM Reference", Article)
    await page.locator("header").getByRole("button", { name: "Add Resource" }).click();
    const resDialog2 = page.getByRole("dialog");
    await resDialog2.getByPlaceholder("e.g. Drizzle ORM Docs").fill("Drizzle ORM Reference");
    await resDialog2.getByLabel("Resource Type").selectOption("article");
    await resDialog2
      .getByPlaceholder("https://example.com")
      .fill("https://orm.drizzle.team/docs/overview");
    await resDialog2
      .getByPlaceholder("Short summary shown on the resource card...")
      .fill("Type-safe SQL ORM and migration toolkit for PostgreSQL.");
    await resDialog2.getByRole("button", { name: "Engineering" }).click();
    await resDialog2.getByRole("button", { name: "Add Resource" }).click();

    await expect(page.getByTestId("resource-card")).toHaveCount(2);

    // 5. Open Resource #1 detail drawer -> Edit -> Save (optimistic version increment)
    await page.getByRole("heading", { name: "PostgreSQL Full-Text Search" }).click();
    const drawer = page.getByRole("dialog");
    await expect(drawer.getByText("Zero external search service needed.")).toBeVisible();
    await drawer.getByRole("button", { name: "Edit", exact: true }).click();

    const editDialog = page.getByRole("dialog");
    await expect(editDialog.getByRole("heading", { name: "Edit Resource" })).toBeVisible();
    const titleInput = editDialog.getByPlaceholder("e.g. Drizzle ORM Docs");
    await titleInput.clear();
    await titleInput.fill("PostgreSQL 17 FTS Guide");
    await editDialog.getByRole("button", { name: "Save Changes" }).click();

    await expect(page.getByRole("heading", { name: "PostgreSQL 17 FTS Guide" })).toBeVisible({
      timeout: 15_000,
    });

    // 6. Favorite Resource #1 and verify Favorites view
    await page.getByLabel("Add PostgreSQL 17 FTS Guide to favorites").click();
    await expect(page.getByText('Added "PostgreSQL 17 FTS Guide" to Favorites')).toBeVisible();
    await sidebar.getByRole("button", { name: /^Favorites/ }).click();
    await expect(page.getByRole("heading", { name: "Favorite Resources" })).toBeVisible();
    await expect(page.getByTestId("resource-card")).toHaveCount(1);
    await expect(page.getByRole("heading", { name: "PostgreSQL 17 FTS Guide" })).toBeVisible();

    // Return to All Resources
    await sidebar.getByRole("button", { name: /^All Resources/ }).click();
    await expect(page.getByTestId("resource-card")).toHaveCount(2);

    // 7. Server-backed PostgreSQL Full-Text Search (tsvector + trigram)
    const toolbarSearch = page.getByLabel("Search workspace resources");
    await toolbarSearch.fill("tsvector trigram");
    await expect(page.getByTestId("resource-card")).toHaveCount(1, { timeout: 10_000 });
    await expect(page.getByRole("heading", { name: "PostgreSQL 17 FTS Guide" })).toBeVisible();
    await page.getByLabel("Clear search").click();
    await expect(page.getByTestId("resource-card")).toHaveCount(2, { timeout: 10_000 });

    // 8. Sort by Title (Drizzle ORM Reference before PostgreSQL 17 FTS Guide)
    await page.getByLabel("Sort resources").click();
    await page.getByRole("menuitem", { name: "Title" }).click();
    await expect(page.getByTestId("resource-card").nth(0)).toContainText("Drizzle ORM Reference");
    await expect(page.getByTestId("resource-card").nth(1)).toContainText("PostgreSQL 17 FTS Guide");

    // 9. Filter by Resource Type (Article) -> Reset all
    await page.getByLabel("Filter resources").click();
    await page.getByRole("button", { name: "Article", exact: true }).click();
    await expect(page.getByTestId("resource-card")).toHaveCount(1, { timeout: 10_000 });
    await expect(page.getByRole("heading", { name: "Drizzle ORM Reference" })).toBeVisible();
    await page.getByRole("button", { name: "Reset all" }).click();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("resource-card")).toHaveCount(2, { timeout: 10_000 });

    // 10. Toggle List View & back to Grid View
    await page.getByLabel("List view").click();
    await expect(page.getByTestId("resource-list-row")).toHaveCount(2);
    await page.getByLabel("Grid view").click();
    await expect(page.getByTestId("resource-card")).toHaveCount(2);

    // 11. Archive & Restore
    await page.getByLabel("More actions for Drizzle ORM Reference").click();
    await page.getByRole("menuitem", { name: "Archive" }).click();
    await expect(page.getByTestId("resource-card")).toHaveCount(1, { timeout: 10_000 });

    await sidebar.getByRole("button", { name: /^Archive/ }).click();
    await expect(page.getByRole("heading", { name: "Archived Resources" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Drizzle ORM Reference" })).toBeVisible();
    await page.getByLabel("More actions for Drizzle ORM Reference").click();
    await page.getByRole("menuitem", { name: "Unarchive" }).click();
    await expect(page.getByRole("heading", { name: "Archive is empty" })).toBeVisible({
      timeout: 10_000,
    });

    await sidebar.getByRole("button", { name: /^All Resources/ }).click();
    await expect(page.getByTestId("resource-card")).toHaveCount(2, { timeout: 10_000 });

    // 12. Trash & Restore
    await page.getByLabel("More actions for Drizzle ORM Reference").click();
    await page.getByRole("menuitem", { name: "Move to Trash" }).click();
    await expect(page.getByTestId("resource-card")).toHaveCount(1, { timeout: 10_000 });

    await sidebar.getByRole("button", { name: /^Trash/ }).click();
    await expect(page.getByRole("heading", { name: "Drizzle ORM Reference" })).toBeVisible();
    await page.getByLabel("More actions for Drizzle ORM Reference").click();
    await page.getByRole("menuitem", { name: "Restore resource" }).click();
    await expect(page.getByRole("heading", { name: "Trash is empty" })).toBeVisible({
      timeout: 10_000,
    });

    await sidebar.getByRole("button", { name: /^All Resources/ }).click();
    await expect(page.getByTestId("resource-card")).toHaveCount(2, { timeout: 10_000 });

    // 13. Import Netscape HTML Bookmarks via Import & Export Modal (with Preview + Malicious URL rejection + Execute)
    await sidebar.getByLabel("Account menu").click();
    await page.getByRole("menuitem", { name: "Import & Export" }).click();

    const ieDialog = page.getByRole("dialog");
    await expect(ieDialog.getByRole("heading", { name: "Import & Export" })).toBeVisible();

    const htmlPayload = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p>
  <DT><H3>Design Resources</H3>
  <DL><p>
    <DT><A HREF="https://ui.shadcn.com" TAGS="React,UI/UX,Tailwind">Shadcn UI</A>
    <DD>Beautifully designed components built with Radix UI and Tailwind CSS.
    <DT><A HREF="https://www.figma.com" TAGS="UI/UX,Free">Figma</A>
    <DD>The collaborative interface design tool.
    <DT><A HREF="javascript:alert('xss')">Blocked Malicious Entry</A>
  </DL><p>
  <DT><H3>Development</H3>
  <DL><p>
    <DT><A HREF="https://vercel.com" TAGS="Next.js">Vercel</A>
    <DD>Develop. Preview. Ship. The best frontend developer experience.
    <DT><A HREF="https://tailwindcss.com" TAGS="Tailwind,Documentation">Tailwind CSS</A>
    <DD>A utility-first CSS framework for rapid UI development.
    <DT><A HREF="https://react.dev" TAGS="React,Tutorial,Documentation">React Documentation</A>
    <DD>The library for web and native user interfaces.
    <DT><A HREF="https://www.typescriptlang.org/docs" TAGS="TypeScript,Documentation">TypeScript Handbook</A>
    <DD>TypeScript is JavaScript with syntax for types.
  </DL><p>
</DL><p>`;

    await ieDialog.getByLabel("Import content").fill(htmlPayload);
    await ieDialog.getByRole("button", { name: "Preview Import" }).click();

    const previewBox = ieDialog.getByTestId("import-preview-summary");
    await expect(previewBox).toBeVisible({ timeout: 10_000 });
    await expect(previewBox).toContainText("Rejected / Invalid Entries (1)");
    await expect(previewBox).toContainText("Shadcn UI");

    await ieDialog.getByRole("button", { name: "Execute Import" }).click();
    const execBox = ieDialog.getByTestId("import-execute-summary");
    await expect(execBox).toBeVisible({ timeout: 10_000 });
    await expect(execBox).toContainText("Created 6");
    await expect(execBox).toContainText("rejected 1");

    // 14. Export JSON & CSV downloads directly from Export tab
    await ieDialog.getByRole("tab", { name: "Export" }).click();

    const [jsonDownload] = await Promise.all([
      page.waitForEvent("download"),
      ieDialog.getByRole("button", { name: "Export JSON" }).click(),
    ]);
    expect(jsonDownload.suggestedFilename()).toMatch(/\.json$/);
    const jsonPath = await jsonDownload.path();
    expect(jsonPath).toBeTruthy();
    const exportedJson = JSON.parse(readFileSync(jsonPath!, "utf8")) as {
      schemaVersion: number;
      source: string;
      resources: Array<{ title: string }>;
    };
    expect(exportedJson.schemaVersion).toBe(1);
    expect(exportedJson.source).toBe("resourcevault");
    expect(exportedJson.resources.length).toBe(8);
    expect(exportedJson.resources.some((r) => r.title === "PostgreSQL 17 FTS Guide")).toBe(true);
    expect(exportedJson.resources.some((r) => r.title === "Shadcn UI")).toBe(true);

    const [csvDownload] = await Promise.all([
      page.waitForEvent("download"),
      ieDialog.getByRole("button", { name: "Export CSV" }).click(),
    ]);
    expect(csvDownload.suggestedFilename()).toMatch(/\.csv$/);
    const csvPath = await csvDownload.path();
    expect(csvPath).toBeTruthy();
    const exportedCsv = readFileSync(csvPath!, "utf8");
    expect(exportedCsv).toContain("PostgreSQL 17 FTS Guide");
    expect(exportedCsv).toContain("Shadcn UI");

    await ieDialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(page.getByTestId("resource-card")).toHaveCount(8, { timeout: 10_000 });

    // Favorite a couple more cards so the live dashboard visually matches reference-dashboard.png
    await page.getByLabel("Add Shadcn UI to favorites").click();
    await expect(page.getByLabel("Remove Shadcn UI from favorites")).toBeVisible();
    await page.getByLabel("Add Vercel to favorites").click();
    await expect(page.getByLabel("Remove Vercel from favorites")).toBeVisible();
    await page.getByLabel("Add Figma to favorites").click();
    await expect(page.getByLabel("Remove Figma from favorites")).toBeVisible();

    // 15. FULL PAGE RELOAD to prove 100% real PostgreSQL 17 persistence!
    await page.reload();
    await expect(page.getByRole("heading", { name: "All Resources" })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByTestId("resource-card")).toHaveCount(8, { timeout: 15_000 });
    await expect(page.getByRole("heading", { name: "PostgreSQL 17 FTS Guide" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Shadcn UI" })).toBeVisible();
    await expect(sidebar.getByText("Engineering")).toBeVisible();
    await expect(sidebar.getByText("Design Resources")).toBeVisible();
    await expect(sidebar.getByText("Development")).toBeVisible();
    await expect(page.getByLabel("Remove PostgreSQL 17 FTS Guide from favorites")).toBeVisible();

    // Verify stats cards reflect real PostgreSQL counts (8 resources, 4 favorites, 3 collections)
    const statsSection = page.getByLabel("Workspace statistics");
    await expect(statsSection).toContainText("8");
    await expect(statsSection).toContainText("4");
    await expect(statsSection).toContainText("3");

    // 16. Capture full-window screenshots of the LIVE authenticated dashboard across Desktop, Tablet, and Mobile!
    mkdirSync(SCREENSHOT_DIR, { recursive: true });

    // Desktop 1440x900
    await page.setViewportSize({ width: 1440, height: 900 });
    const bodyBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(bodyBg).toBe("rgb(23, 23, 23)");
    const desktopCards = page.getByTestId("resource-card");
    const desktopRow1 = await Promise.all(
      [0, 1, 2, 3].map((i) => desktopCards.nth(i).boundingBox()),
    );
    expect(desktopRow1.every((b) => b !== null)).toBe(true);
    for (const box of desktopRow1) {
      expect(Math.abs(box!.y - desktopRow1[0]!.y)).toBeLessThan(2);
    }
    const desktopOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(desktopOverflow).toBeLessThanOrEqual(0);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "desktop-1440x900.png") });

    // Tablet 768x1024
    await page.setViewportSize({ width: 768, height: 1024 });
    const [t0, t1, t2] = await Promise.all([
      desktopCards.nth(0).boundingBox(),
      desktopCards.nth(1).boundingBox(),
      desktopCards.nth(2).boundingBox(),
    ]);
    expect(Math.abs(t0!.y - t1!.y)).toBeLessThan(2);
    expect(t2!.y).toBeGreaterThan(t0!.y + 100);
    const tabletOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(tabletOverflow).toBeLessThanOrEqual(0);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "tablet-768x1024.png") });

    // Mobile 390x844
    await page.setViewportSize({ width: 390, height: 844 });
    const [m0, m1] = await Promise.all([
      desktopCards.nth(0).boundingBox(),
      desktopCards.nth(1).boundingBox(),
    ]);
    expect(m1!.y).toBeGreaterThan(m0!.y + 100);
    const mobileOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(mobileOverflow).toBeLessThanOrEqual(0);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "mobile-390x844.png") });
  });

  test("STRICT multi-user isolation: User B in isolated browser context sees ZERO of User A's resources and receives 403/404 probing User A's API endpoints", async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(90_000);

    const contextA = await browser.newContext({ baseURL });
    const contextB = await browser.newContext({ baseURL });

    try {
      const pageA = await contextA.newPage();
      await pageA.setViewportSize({ width: 1440, height: 900 });
      await signUpViaUi(pageA, "Private Owner A", uniqueEmail("iso-a"), "PrivateAlpha123!");

      // User A creates a secret resource in their Personal Workspace
      await pageA.locator("header").getByRole("button", { name: "Add Resource" }).click();
      const dialogA = pageA.getByRole("dialog");
      await dialogA.getByPlaceholder("e.g. Drizzle ORM Docs").fill("User A Top Secret Blueprint");
      await dialogA
        .getByPlaceholder("https://example.com")
        .fill("https://secret-alpha.example.com/blueprint");
      await dialogA
        .getByPlaceholder("Short summary shown on the resource card...")
        .fill("Confidential resource that User B must never see.");
      await dialogA.getByRole("button", { name: "Add Resource" }).click();
      await expect(
        pageA.getByRole("heading", { name: "User A Top Secret Blueprint" }),
      ).toBeVisible();

      // Fetch User A's workspace ID and resource ID via User A's authenticated API session
      const wsAResponse = await contextA.request.get("/api/v1/workspaces");
      expect(wsAResponse.status()).toBe(200);
      const wsABody = (await wsAResponse.json()) as {
        data: Array<{ id: string; type: string }>;
      };
      const wsAId = wsABody.data.find((w) => w.type === "personal")!.id;
      expect(wsAId).toBeTruthy();

      const resAList = await contextA.request.get(`/api/v1/workspaces/${wsAId}/resources`);
      expect(resAList.status()).toBe(200);
      const resABody = (await resAList.json()) as {
        data: Array<{ id: string; title: string; version: number }>;
      };
      const secretResA = resABody.data.find((r) => r.title === "User A Top Secret Blueprint");
      expect(secretResA).toBeDefined();

      // Second completely isolated browser context registers User B
      const pageB = await contextB.newPage();
      await pageB.setViewportSize({ width: 1440, height: 900 });
      await signUpViaUi(pageB, "Isolated User B", uniqueEmail("iso-b"), "PrivateBeta123!");

      // Confirm User B sees ZERO of User A's resources in the UI
      await expect(pageB.getByRole("heading", { name: "Your vault is empty" })).toBeVisible({
        timeout: 15_000,
      });
      await expect(pageB.getByText("User A Top Secret Blueprint")).toHaveCount(0);

      // Fetch User B's own workspace ID
      const wsBResponse = await contextB.request.get("/api/v1/workspaces");
      expect(wsBResponse.status()).toBe(200);
      const wsBBody = (await wsBResponse.json()) as {
        data: Array<{ id: string; type: string }>;
      };
      const wsBId = wsBBody.data.find((w) => w.type === "personal")!.id;
      expect(wsBId).not.toBe(wsAId);
      expect(wsBBody.data.some((w) => w.id === wsAId)).toBe(false);

      const originHeader = { origin: baseURL ?? "http://127.0.0.1:3000" };

      // User B directly probing User A's workspace endpoints MUST receive 403
      const probeList = await contextB.request.get(`/api/v1/workspaces/${wsAId}/resources`);
      expect(probeList.status()).toBe(403);

      const probeStats = await contextB.request.get(`/api/v1/workspaces/${wsAId}/stats`);
      expect(probeStats.status()).toBe(403);

      const probeDetail = await contextB.request.get(
        `/api/v1/workspaces/${wsAId}/resources/${secretResA!.id}`,
      );
      expect(probeDetail.status()).toBe(403);

      const probePatch = await contextB.request.patch(
        `/api/v1/workspaces/${wsAId}/resources/${secretResA!.id}`,
        {
          headers: originHeader,
          data: { title: "Hijacked by User B", expectedVersion: secretResA!.version },
        },
      );
      expect(probePatch.status()).toBe(403);

      const probeDelete = await contextB.request.delete(
        `/api/v1/workspaces/${wsAId}/resources/${secretResA!.id}`,
        { headers: originHeader },
      );
      expect(probeDelete.status()).toBe(403);

      const probeImport = await contextB.request.post(`/api/v1/workspaces/${wsAId}/import`, {
        headers: originHeader,
        data: {
          mode: "execute",
          format: "csv",
          content: "title,url\nIntruder,https://evil.example.com",
          duplicatePolicy: "skip",
        },
      });
      expect(probeImport.status()).toBe(403);

      const probeExport = await contextB.request.get(
        `/api/v1/workspaces/${wsAId}/export?format=json`,
      );
      expect(probeExport.status()).toBe(403);

      // Cross-tenant IDOR: User B probing User A's resource ID inside User B's own workspace -> 404
      const probeIdor = await contextB.request.get(
        `/api/v1/workspaces/${wsBId}/resources/${secretResA!.id}`,
      );
      expect(probeIdor.status()).toBe(404);

      // Verify User B can Sign Out cleanly and is redirected to /sign-in
      await pageB.getByLabel("Workspace sidebar").getByLabel("Account menu").click();
      await pageB.getByRole("menuitem", { name: "Sign Out" }).click();
      await expect(pageB).toHaveURL(/\/sign-in$/);

      // Re-visiting / after sign out redirects back to /sign-in
      await pageB.goto("/");
      await expect(pageB).toHaveURL(/\/sign-in$/);
    } finally {
      await contextA.close();
      await contextB.close();
    }
  });
});
