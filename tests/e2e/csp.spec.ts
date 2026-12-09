import { expect, test } from "@playwright/test";

test.describe("Strict Nonce-Based Content Security Policy", () => {
  test("rotates cryptographic nonces per request and enforces strict directives without inline script allowances", async ({
    request,
    page,
  }) => {
    const routes = [
      "/sign-in",
      "/sign-up",
      "/forgot-password",
      "/reset-password",
      "/verify-email",
      "/?demo=1",
    ];

    const seenNonces = new Set<string>();
    for (const route of routes) {
      const res = await request.get(route);
      expect(res.status()).toBe(200);
      const csp = res.headers()["content-security-policy"] ?? "";
      expect(csp).toContain("default-src 'self'");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toContain("object-src 'none'");
      expect(csp).toContain("base-uri 'self'");
      expect(csp).toContain("form-action 'self'");

      const scriptSrc = csp.split(";").find((d) => d.trim().startsWith("script-src")) ?? "";
      expect(scriptSrc).not.toContain("'unsafe-inline'");
      expect(scriptSrc).toContain("'strict-dynamic'");

      const match = scriptSrc.match(/'nonce-([^']+)'/);
      expect(match?.[1]).toBeTruthy();
      seenNonces.add(match![1]!);
    }

    // Every request must receive a fresh nonce
    expect(seenNonces.size).toBe(routes.length);

    // JSON API health route emits strict non-rendering CSP
    const healthRes = await request.get("/api/health");
    expect(healthRes.headers()["content-security-policy"]).toContain("default-src 'none'");

    // Interactive Radix Dialog / Popover / DropdownMenu operate with zero inline CSP violations
    const violations: Array<{ effectiveDirective: string; blockedURI: string }> = [];
    await page.exposeFunction(
      "__rvRecordCspViolation",
      (entry: { effectiveDirective: string; blockedURI: string }) => {
        violations.push(entry);
      },
    );
    await page.addInitScript(() => {
      window.addEventListener("securitypolicyviolation", (event) => {
        const record = (
          window as unknown as {
            __rvRecordCspViolation?: (e: {
              effectiveDirective: string;
              blockedURI: string;
            }) => void;
          }
        ).__rvRecordCspViolation;
        record?.({
          effectiveDirective: event.effectiveDirective,
          blockedURI: event.blockedURI,
        });
      });
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/?demo=1");
    await expect(page.getByTestId("resource-card")).toHaveCount(16);

    // Open Radix Dialog, Sort DropdownMenu, and Filter Popover
    await page.locator("header").getByRole("button", { name: "Add Resource" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");

    await page.getByLabel("Sort resources").click();
    await expect(page.getByRole("menuitem", { name: "Title" })).toBeVisible();
    await page.keyboard.press("Escape");

    await page.getByLabel("Filter resources").click();
    await expect(page.getByText("Filter Resources")).toBeVisible();
    await page.keyboard.press("Escape");

    // Zero inline script or style CSP violations allowed
    const inlineViolations = violations.filter((v) => v.blockedURI === "inline");
    expect(inlineViolations).toEqual([]);
  });
});
