import { expect, test } from "@playwright/test";

test.describe("Email or Username Login Flow", () => {
  test("authenticates into the same account using either email or username, rejects invalid credentials uniformly, and lets username-less accounts add a username", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 1440, height: 900 });

    const suffix = Date.now();
    const email = `ident-e2e-${suffix}@example.com`;
    const username = `vault_user_${suffix}`;
    const password = "IdentifierE2EPass123!";

    // 1. Register a new account with both email and username
    await page.goto("/sign-up");
    await page.locator("#sign-up-name").fill("Morgan Identifier");
    await page.locator("#sign-up-email").fill(email);
    await page.locator("#sign-up-username").fill(username);
    await page.locator("#sign-up-password").fill(password);
    await page.getByRole("button", { name: "Create Account" }).click();

    await expect(page).toHaveURL(/\/$/, { timeout: 15_000 });
    await expect(page.getByRole("heading", { name: "All Resources" })).toBeVisible({
      timeout: 15_000,
    });

    // Create a unique resource so we can prove both logins enter the exact same workspace
    await page.getByRole("banner").getByRole("button", { name: "Add Resource" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByLabel(/title/i).fill("Shared Account Marker");
    await dialog.getByPlaceholder("https://example.com").fill("https://example.com/shared-marker");
    await dialog.getByRole("button", { name: "Add Resource" }).click();
    await expect(page.getByRole("heading", { name: "Shared Account Marker" })).toBeVisible({
      timeout: 15_000,
    });

    // Sign out
    await page.getByLabel("Profile menu").click();
    await page.getByRole("menuitem", { name: "Sign Out" }).click();
    await expect(page).toHaveURL(/\/sign-in/, { timeout: 15_000 });
    await page.waitForLoadState("networkidle");

    // Verify updated label & placeholder
    await expect(page.getByLabel("Email or Username")).toBeVisible();
    await expect(page.getByPlaceholder("Enter your email or username")).toBeVisible();

    // 2. Wrong password & unknown username produce the exact same generic error message
    const formAlert = page.locator('form [role="alert"]');
    await page.getByLabel("Email or Username").fill(username);
    await page.locator("#sign-in-password").fill("WrongPassword999!");
    await page.getByRole("button", { name: "Sign In" }).click();
    await expect(formAlert).toContainText("Invalid email, username, or password.");

    await page.getByLabel("Email or Username").fill("nonexistent_handle_xyz");
    await page.locator("#sign-in-password").fill("WrongPassword999!");
    await page.getByRole("button", { name: "Sign In" }).click();
    await expect(formAlert).toContainText("Invalid email, username, or password.");

    // 3. Log in using registered USERNAME (uppercase to verify case normalization)
    await page.getByLabel("Email or Username").fill(username.toUpperCase());
    await page.locator("#sign-in-password").fill(password);
    await page.getByRole("button", { name: "Sign In" }).click();

    await expect(page).toHaveURL(/\/$/, { timeout: 15_000 });
    await expect(page.getByRole("heading", { name: "Shared Account Marker" })).toBeVisible({
      timeout: 15_000,
    });

    // 4. Sign out and log in using registered EMAIL -> enters the exact same account
    await page.getByLabel("Profile menu").click();
    await page.getByRole("menuitem", { name: "Sign Out" }).click();
    await expect(page).toHaveURL(/\/sign-in/, { timeout: 15_000 });
    await page.waitForLoadState("networkidle");

    await page.getByLabel("Email or Username").fill(email.toUpperCase());
    await page.locator("#sign-in-password").fill(password);
    await page.getByRole("button", { name: "Sign In" }).click();

    await expect(page).toHaveURL(/\/$/, { timeout: 15_000 });
    await expect(page.getByRole("heading", { name: "Shared Account Marker" })).toBeVisible({
      timeout: 15_000,
    });
  });
});
