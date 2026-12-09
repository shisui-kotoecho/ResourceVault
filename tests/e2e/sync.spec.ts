import { expect, test } from "@playwright/test";

test.describe("Multi-Device Synchronization, Conflict Protection & Network Recovery", () => {
  test("syncs resources across two active sessions, prevents silent overwrites on conflict, and recovers from offline network drops", async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const uniqueEmail = `sync-e2e-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@example.com`;
    const password = "SyncE2ePassword123!";

    const contextA = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const contextB = await browser.newContext({ viewport: { width: 1440, height: 900 } });

    try {
      const pageA = await contextA.newPage();
      const pageB = await contextB.newPage();

      // 1. Device A signs up in local zero-SMTP mode
      await pageA.goto("/sign-up");
      await expect(pageA.getByRole("heading", { name: "Create your account" })).toBeVisible();
      await pageA.locator("#sign-up-name").fill("Sync Tester");
      await pageA.locator("#sign-up-email").fill(uniqueEmail);
      await pageA.locator("#sign-up-password").fill(password);
      await pageA.getByRole("button", { name: "Create Account" }).click();
      await expect(pageA).toHaveURL(/\/$/, { timeout: 15_000 });
      await expect(pageA.getByRole("heading", { name: "All Resources" })).toBeVisible({
        timeout: 15_000,
      });

      // 2. Device B signs in with a separate session as the same user
      await pageB.goto("/sign-in");
      await expect(pageB.getByRole("heading", { name: "Welcome back" })).toBeVisible();
      await pageB.locator("#sign-in-email").fill(uniqueEmail);
      await pageB.locator("#sign-in-password").fill(password);
      await pageB.getByRole("button", { name: "Sign In" }).click();
      await expect(pageB).toHaveURL(/\/$/, { timeout: 15_000 });
      await expect(pageB.getByRole("heading", { name: "All Resources" })).toBeVisible({
        timeout: 15_000,
      });

      // 3. Device A creates a resource -> Device B automatically syncs it without full reload!
      await pageA.locator("header").getByRole("button", { name: "Add Resource" }).click();
      const dialogA = pageA.getByRole("dialog");
      await dialogA.getByPlaceholder("e.g. Drizzle ORM Docs").fill("Cross-Device Synced Doc");
      await dialogA.getByPlaceholder("https://example.com").fill("https://example.org/sync-doc");
      await dialogA.getByRole("button", { name: "Add Resource" }).click();
      await expect(pageA.getByRole("heading", { name: "Cross-Device Synced Doc" })).toBeVisible({
        timeout: 15_000,
      });

      // Wait for Device B's live delta sync loop (<= 12s, zero manual page.reload!)
      await expect(pageB.getByRole("heading", { name: "Cross-Device Synced Doc" })).toBeVisible({
        timeout: 12_000,
      });

      // 4. Concurrent Edit Conflict Protection (no silent overwrite!)
      // Both Device A and Device B open the Edit modal on v1
      await pageA.getByLabel("More actions for Cross-Device Synced Doc").click();
      await pageA.getByRole("menuitem", { name: "Edit resource" }).click();
      await pageB.getByLabel("More actions for Cross-Device Synced Doc").click();
      await pageB.getByRole("menuitem", { name: "Edit resource" }).click();

      // Device A saves first (v1 -> v2)
      const editA = pageA.getByRole("dialog");
      const titleInputA = editA.getByPlaceholder("e.g. Drizzle ORM Docs");
      await titleInputA.clear();
      await titleInputA.fill("Device A Saved v2");
      await editA.getByRole("button", { name: "Save Changes" }).click();
      await expect(pageA.getByRole("heading", { name: "Device A Saved v2" })).toBeVisible({
        timeout: 15_000,
      });

      // Device B attempts to save stale v1 -> MUST display 409 conflict banner showing Device A's v2 title!
      const editB = pageB.getByRole("dialog");
      const titleInputB = editB.getByPlaceholder("e.g. Drizzle ORM Docs");
      await titleInputB.clear();
      await titleInputB.fill("Device B Explicit v3");
      await editB.getByRole("button", { name: "Save Changes" }).click();

      const conflictBanner = editB.getByTestId("version-conflict-banner");
      await expect(conflictBanner).toBeVisible({ timeout: 15_000 });
      await expect(conflictBanner).toContainText("Device A Saved v2");

      // Device B explicitly resolves conflict by choosing "Keep my changes (Save as v3)"
      await conflictBanner.getByRole("button", { name: /Keep my changes/i }).click();
      await expect(pageB.getByRole("heading", { name: "Device B Explicit v3" })).toBeVisible({
        timeout: 15_000,
      });

      // Device A automatically receives Device B's resolved v3!
      await expect(pageA.getByRole("heading", { name: "Device B Explicit v3" })).toBeVisible({
        timeout: 12_000,
      });

      // 5. Network Failure Recovery: abort /sync/changes on Device B -> offline banner -> restore -> recovers!
      let simulateNetworkDown = true;
      await pageB.route("**/api/v1/workspaces/*/sync/**", async (route) => {
        if (simulateNetworkDown) {
          await route.abort("failed");
        } else {
          await route.continue();
        }
      });

      // Trigger sync while network is down
      await pageB.getByTestId("sync-status-button").click();
      await expect(pageB.getByTestId("sync-offline-banner")).toBeVisible({ timeout: 8_000 });

      // Restore network connectivity and click Retry sync -> recovers cleanly!
      simulateNetworkDown = false;
      await pageB.getByRole("button", { name: "Retry sync" }).click();
      await expect(pageB.getByTestId("sync-offline-banner")).toBeHidden({ timeout: 8_000 });
      await expect(pageB.getByTestId("sync-status-button")).toHaveAttribute(
        "data-sync-status",
        "synced",
      );
    } finally {
      await contextA.close();
      await contextB.close();
    }
  });
});
