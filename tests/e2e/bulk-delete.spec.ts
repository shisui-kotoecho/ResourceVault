import { expect, test } from "@playwright/test";

test.describe("Bulk Resource Deletion & Cross-User Protection", () => {
  test("confirms before trashing, cancels safely, bulk-deletes to Trash, bulk-purges Trash, and blocks cross-user bulk delete", async ({
    browser,
    page,
  }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1440, height: 900 });

    const suffix = Date.now();
    const user1Email = `bulk-del-u1-${suffix}@example.com`;
    const user2Email = `bulk-del-u2-${suffix}@example.com`;
    const password = "BulkDeletePass123!";

    // 1. Register User 1
    await page.goto("/sign-up");
    await page.locator("#sign-up-name").fill("Bulk Delete Owner");
    await page.locator("#sign-up-email").fill(user1Email);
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

    // Seed 4 resources
    const seedRes = await page.request.post(`${origin}/api/v1/workspaces/${wsId}/import`, {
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
            { title: "Keep Resource Alpha", url: "https://example.com/keep-alpha" },
            { title: "Keep Resource Beta", url: "https://example.com/keep-beta" },
            { title: "Trash Target Gamma", url: "https://example.com/trash-gamma" },
            { title: "Trash Target Delta", url: "https://example.com/trash-delta" },
          ],
        }),
      },
    });
    expect(seedRes.ok()).toBe(true);

    await page.reload();
    await expect(page.getByTestId("resource-card")).toHaveCount(4, { timeout: 15_000 });

    // 2. Select 2 resources -> open confirmation dialog -> Cancel preserves all 4 items
    const card0 = page.getByTestId("resource-card").nth(0);
    const card1 = page.getByTestId("resource-card").nth(1);
    await card0.hover();
    await card0.getByTestId("resource-select-checkbox").click();
    await card1.getByTestId("resource-select-checkbox").click();

    await expect(page.getByTestId("bulk-selected-count")).toHaveText("2 resources selected");
    await page.getByTestId("bulk-delete-button").click();

    const confirmDialog = page.getByTestId("bulk-delete-confirm-dialog");
    await expect(confirmDialog).toBeVisible();
    await expect(confirmDialog).toContainText("Delete selected resources?");
    await expect(confirmDialog).toContainText("2 selected resources");

    await confirmDialog.getByRole("button", { name: "Cancel" }).click();
    await expect(confirmDialog).toBeHidden();
    await expect(page.getByTestId("resource-card")).toHaveCount(4);

    // 3. Confirm Delete Resources -> moves 2 selected items to Trash, leaves 2 active
    await page.getByTestId("bulk-delete-button").click();
    await expect(confirmDialog).toBeVisible();
    await page.getByTestId("confirm-bulk-delete-button").click();

    await expect(confirmDialog).toBeHidden({ timeout: 15_000 });
    await expect(page.getByTestId("bulk-action-toolbar")).toBeHidden();
    await expect(page.getByTestId("resource-card")).toHaveCount(2, { timeout: 15_000 });

    // 4. Open Trash view -> Select All -> bulk permanent delete
    await page.getByRole("button", { name: /Trash/i }).click();
    await expect(page.getByRole("heading", { name: "Trash", level: 2 })).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.getByTestId("resource-card")).toHaveCount(2, { timeout: 15_000 });

    await page.getByTestId("select-all-displayed").click();
    await expect(page.getByTestId("bulk-selected-count")).toHaveText("2 resources selected");
    await page.getByTestId("bulk-delete-button").click();

    await expect(confirmDialog).toBeVisible();
    await expect(confirmDialog).toContainText("Permanently delete selected resources?");
    await page.getByTestId("confirm-bulk-delete-button").click();

    await expect(confirmDialog).toBeHidden({ timeout: 15_000 });
    await expect(page.getByTestId("resource-card")).toHaveCount(0, { timeout: 15_000 });

    // Fetch remaining active resource IDs belonging to User 1
    const remainingRes = await page.request.get(`${origin}/api/v1/workspaces/${wsId}/resources`);
    expect(remainingRes.ok()).toBe(true);
    const remainingJson = (await remainingRes.json()) as { data: Array<{ id: string }> };
    expect(remainingJson.data).toHaveLength(2);
    const protectedResourceIds = remainingJson.data.map((r) => r.id);

    // 5. Register User 2 in isolated context and verify cross-user bulk delete is blocked (403)
    const user2Context = await browser.newContext();
    const user2Page = await user2Context.newPage();
    try {
      await user2Page.goto(`${origin}/sign-up`);
      await user2Page.locator("#sign-up-name").fill("Unauthorized Attacker");
      await user2Page.locator("#sign-up-email").fill(user2Email);
      await user2Page.locator("#sign-up-password").fill(password);
      await user2Page.getByRole("button", { name: "Create Account" }).click();
      await expect(user2Page).toHaveURL(/\/$/, { timeout: 30_000 });

      const crossAttackRes = await user2Page.request.post(
        `${origin}/api/v1/workspaces/${wsId}/resources/bulk-delete`,
        {
          headers: { Origin: origin },
          data: {
            mode: "permanent",
            ids: protectedResourceIds,
          },
        },
      );
      expect(crossAttackRes.status()).toBe(403);
    } finally {
      await user2Context.close();
    }

    // Verify User 1's 2 active resources are still completely intact
    const verifyRes = await page.request.get(`${origin}/api/v1/workspaces/${wsId}/resources`);
    expect(verifyRes.ok()).toBe(true);
    const verifyJson = (await verifyRes.json()) as { data: Array<{ id: string }> };
    expect(verifyJson.data).toHaveLength(2);
  });
});
