import { expect, test } from "@playwright/test";

test.describe("Bulk Resource Selection Flow", () => {
  test("supports individual select, Grid/List sync, Select All on page, filter reset, and paginated select-all-matching", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1440, height: 900 });

    const suffix = Date.now();
    const email = `bulk-sel-e2e-${suffix}@example.com`;
    const password = "BulkSelectPass123!";

    // 1. Register a fresh user with an empty personal workspace
    await page.goto("/sign-up");
    await page.locator("#sign-up-name").fill("Selection Tester");
    await page.locator("#sign-up-email").fill(email);
    await page.locator("#sign-up-password").fill(password);
    await page.getByRole("button", { name: "Create Account" }).click();

    await expect(page).toHaveURL(/\/$/, { timeout: 30_000 });
    await expect(page.getByRole("heading", { name: "All Resources" })).toBeVisible({
      timeout: 20_000,
    });

    const origin = new URL(page.url()).origin;
    const wsRes = await page.request.get(`${origin}/api/v1/workspaces`);
    expect(wsRes.ok()).toBe(true);
    const wsJson = (await wsRes.json()) as { data: Array<{ id: string }> };
    const wsId = wsJson.data[0]!.id;

    // 2. Seed 3 initial resources via JSON import (single request)
    const initialImportRes = await page.request.post(`${origin}/api/v1/workspaces/${wsId}/import`, {
      headers: { Origin: origin },
      data: {
        format: "json",
        mode: "execute",
        duplicatePolicy: "create_duplicate",
        content: JSON.stringify({
          schemaVersion: 1,
          exportedAt: new Date().toISOString(),
          source: "resourcevault",
          collections: [],
          tags: [],
          resources: [
            {
              title: "Alpha Architecture Guide",
              url: "https://example.com/alpha",
              description: "First selection test resource",
            },
            {
              title: "Beta PostgreSQL Tuning",
              url: "https://example.com/beta",
              description: "Second selection test resource",
            },
            {
              title: "Gamma Security Handbook",
              url: "https://example.com/gamma",
              description: "Third selection test resource",
            },
          ],
        }),
      },
    });
    expect(initialImportRes.ok()).toBe(true);
    const initialImportJson = (await initialImportRes.json()) as { data: { created: number } };
    expect(initialImportJson.data.created).toBe(3);

    await page.reload();
    await expect(page.getByTestId("resource-card")).toHaveCount(3, { timeout: 15_000 });

    // Bulk toolbar must stay hidden when nothing is selected
    await expect(page.getByTestId("bulk-action-toolbar")).toBeHidden();

    // Normal card click still opens the detail drawer without toggling selection
    await page.getByTestId("resource-card").first().click();
    await expect(page.getByRole("dialog")).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId("bulk-action-toolbar")).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden({ timeout: 5_000 });

    // 3. Individual checkbox selection in Grid View
    const firstCard = page.getByTestId("resource-card").nth(0);
    const secondCard = page.getByTestId("resource-card").nth(1);
    await firstCard.hover();
    await firstCard.getByTestId("resource-select-checkbox").click();

    await expect(page.getByTestId("bulk-action-toolbar")).toBeVisible();
    await expect(page.getByTestId("bulk-selected-count")).toHaveText("1 resource selected");
    await expect(firstCard).toHaveAttribute("data-selected", "true");

    await secondCard.getByTestId("resource-select-checkbox").click();
    await expect(page.getByTestId("bulk-selected-count")).toHaveText("2 resources selected");

    // 4. Switch to List View -> selection persists and checkboxes reflect state
    await page.getByRole("button", { name: "List view" }).click();
    await expect(page.getByTestId("resource-list-row")).toHaveCount(3);
    await expect(page.getByTestId("bulk-selected-count")).toHaveText("2 resources selected");
    await expect(
      page.getByTestId("resource-list-row").nth(0).getByTestId("resource-select-checkbox"),
    ).toHaveAttribute("aria-checked", "true");
    await expect(
      page.getByTestId("resource-list-row").nth(2).getByTestId("resource-select-checkbox"),
    ).toHaveAttribute("aria-checked", "false");

    // 5. Select All selects all 3 displayed items; Clear Selection hides toolbar
    await page.getByTestId("select-all-displayed").click();
    await expect(page.getByTestId("bulk-selected-count")).toHaveText("3 resources selected");
    await expect(page.getByTestId("select-all-displayed")).toContainText("Deselect All");

    await page
      .getByTestId("bulk-action-toolbar")
      .getByRole("button", { name: "Clear Selection" })
      .click();
    await expect(page.getByTestId("bulk-action-toolbar")).toBeHidden();

    // 6. Changing search filter automatically clears active selection
    await page.getByRole("button", { name: "Grid view" }).click();
    await page.getByTestId("select-all-displayed").click();
    await expect(page.getByTestId("bulk-selected-count")).toHaveText("3 resources selected");

    const searchInput = page.getByLabel("Search workspace resources");
    await searchInput.fill("Alpha");
    await expect(page.getByTestId("resource-card")).toHaveCount(1, { timeout: 10_000 });
    await expect(page.getByTestId("bulk-action-toolbar")).toBeHidden();

    await searchInput.fill("");
    await expect(page.getByTestId("resource-card")).toHaveCount(3, { timeout: 10_000 });

    // 7. Paginated Select All (50 total resources vs 48 page limit)
    const extraItems = Array.from({ length: 47 }, (_, index) => ({
      title: `Paginated Resource ${String(index + 1).padStart(2, "0")}`,
      url: `https://example.com/paginated-${index + 1}`,
      description: `Pagination batch item #${index + 1}`,
    }));
    const batchImportRes = await page.request.post(`${origin}/api/v1/workspaces/${wsId}/import`, {
      headers: { Origin: origin },
      data: {
        format: "json",
        mode: "execute",
        duplicatePolicy: "create_duplicate",
        content: JSON.stringify({
          schemaVersion: 1,
          exportedAt: new Date().toISOString(),
          source: "resourcevault",
          collections: [],
          tags: [],
          resources: extraItems,
        }),
      },
    });
    expect(batchImportRes.ok()).toBe(true);
    const batchImportJson = (await batchImportRes.json()) as { data: { created: number } };
    expect(batchImportJson.data.created).toBe(47);

    await page.reload();
    await expect(page.getByTestId("resource-card")).toHaveCount(48, { timeout: 15_000 });

    // Default Select All selects ONLY the 48 displayed page resources
    await page.getByTestId("select-all-displayed").click();
    await expect(page.getByTestId("bulk-selected-count")).toHaveText("48 resources selected");
    await expect(page.getByTestId("select-all-matching-banner")).toBeVisible();
    await expect(page.getByTestId("select-all-matching-button")).toHaveText(
      "Select all 50 matching resources",
    );

    // Explicit opt-in selects all 50 matching resources
    await page.getByTestId("select-all-matching-button").click();
    await expect(page.getByTestId("bulk-selected-count")).toHaveText("50 resources selected");
    await expect(page.getByTestId("all-matching-active-banner")).toBeVisible();

    // Unchecking 1 item decrements count to 49
    await page.getByTestId("resource-card").first().getByTestId("resource-select-checkbox").click();
    await expect(page.getByTestId("bulk-selected-count")).toHaveText("49 resources selected");

    // Clear Selection resets completely
    await page
      .getByTestId("bulk-action-toolbar")
      .getByRole("button", { name: "Clear Selection" })
      .first()
      .click();
    await expect(page.getByTestId("bulk-action-toolbar")).toBeHidden();
  });
});
