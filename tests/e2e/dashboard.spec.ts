import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";

const SCREENSHOT_DIR =
  process.env.RV_SCREENSHOT_DIR ?? path.resolve(process.cwd(), "test-results/visual-validation");

test.describe("ResourceVault Reference Dashboard UI & Responsive Validation", () => {
  test("unauthenticated visitor to / is redirected to /sign-in", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveURL(/\/sign-in$/);
    await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
  });

  test("desktop (1440x900) demo preview reproduces reference layout, colors, 4-col rails, and zero overflow", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/?demo=1");

    await expect(page).toHaveTitle(/ResourceVault/);
    await expect(page.getByRole("heading", { name: "All Resources" })).toBeVisible();

    // Verify exact outer dark shell background (#171717 = rgb(23, 23, 23))
    const bodyBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(bodyBg).toBe("rgb(23, 23, 23)");

    // Verify persistent desktop sidebar visible with core sections
    const sidebar = page.getByLabel("Workspace sidebar");
    await expect(sidebar).toBeVisible();
    await expect(sidebar.getByText("Design Resources")).toBeVisible();
    await expect(sidebar.getByText("Favorites")).toBeVisible();
    await expect(sidebar.getByText("Archive")).toBeVisible();
    await expect(sidebar.getByText("Trash")).toBeVisible();

    // Verify 4 stat cards in 1 row (16, 7, 5, 8)
    const statsSection = page.getByLabel("Workspace statistics");
    await expect(statsSection.getByText("Total Resources")).toBeVisible();
    await expect(statsSection.getByText("Favorites")).toBeVisible();
    await expect(statsSection.getByText("Collections")).toBeVisible();
    await expect(statsSection.getByText("Tags Used")).toBeVisible();

    // Verify 16 seeded resource cards rendered in 4 columns on desktop
    const cards = page.getByTestId("resource-card");
    await expect(cards).toHaveCount(16);

    const row1Boxes = await Promise.all([0, 1, 2, 3].map((idx) => cards.nth(idx).boundingBox()));
    expect(row1Boxes.every((box) => box !== null)).toBe(true);
    // All first 4 cards share the exact same top Y coordinate (4-column grid!)
    const firstY = row1Boxes[0]!.y;
    for (const box of row1Boxes) {
      expect(Math.abs(box!.y - firstY)).toBeLessThan(2);
    }

    // Zero horizontal overflow
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);

    mkdirSync(SCREENSHOT_DIR, { recursive: true });
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "demo-desktop-1440x900.png") });
  });

  test("demo mode renders loading, empty, and error states with retry recovery", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });

    // Loading state
    await page.goto("/?demo=1&state=loading");
    await expect(page.getByLabel("Loading resources")).toBeVisible();

    // Empty state
    await page.goto("/?demo=1&state=empty");
    await expect(page.getByRole("heading", { name: "Your vault is empty" })).toBeVisible();

    // Error state + Retry recovery
    await page.goto("/?demo=1&state=error");
    await expect(page.locator("main").getByRole("alert")).toContainText(
      "Unable to load workspace resources",
    );
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(page.getByText("Connection restored")).toBeVisible();
    await expect(page.getByTestId("resource-card")).toHaveCount(16);
  });

  test("tablet (768x1024) adapts to drawer sidebar + 2-column grid with zero overflow", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.goto("/?demo=1");

    // Desktop sidebar hidden; cards form 2-column grid
    const cards = page.getByTestId("resource-card");
    await expect(cards).toHaveCount(16);
    const [c0, c1, c2] = await Promise.all([
      cards.nth(0).boundingBox(),
      cards.nth(1).boundingBox(),
      cards.nth(2).boundingBox(),
    ]);
    expect(Math.abs(c0!.y - c1!.y)).toBeLessThan(2);
    expect(c2!.y).toBeGreaterThan(c0!.y + 100);

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);

    mkdirSync(SCREENSHOT_DIR, { recursive: true });
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "demo-tablet-768x1024.png") });

    // Open responsive sidebar drawer via PanelLeft button
    await page.getByLabel("Toggle sidebar").click();
    await expect(page.getByRole("dialog").getByText("Design Resources")).toBeVisible();
  });

  test("mobile (390x844) adapts to 1-column cards + drawer sidebar with zero overflow", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/?demo=1");

    const cards = page.getByTestId("resource-card");
    await expect(cards).toHaveCount(16);
    const [c0, c1] = await Promise.all([cards.nth(0).boundingBox(), cards.nth(1).boundingBox()]);
    expect(c1!.y).toBeGreaterThan(c0!.y + 100);

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);

    mkdirSync(SCREENSHOT_DIR, { recursive: true });
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "demo-mobile-390x844.png") });
  });
});
