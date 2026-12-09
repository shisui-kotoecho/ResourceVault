import { expect, test } from "@playwright/test";

test.describe("ResourceVault Foundation & Health API", () => {
  test("GET /api/health returns standardized service health envelope", async ({ request }) => {
    const response = await request.get("/api/health");
    expect(response.status()).toBe(200);

    const body = (await response.json()) as {
      data: {
        status: string;
        service: string;
        checks: {
          app: string;
          database: { status: string };
        };
      };
    };

    expect(body.data.service).toBe("resourcevault");
    expect(body.data.checks.app).toBe("ok");
    expect(["connected", "unconfigured", "unreachable"]).toContain(
      body.data.checks.database.status,
    );
  });

  test("GET /api/v1/me rejects unauthenticated requests with 401", async ({ request }) => {
    const response = await request.get("/api/v1/me");
    expect(response.status()).toBe(401);

    const body = (await response.json()) as {
      error: { code: string; message: string; requestId: string };
    };
    expect(body.error.code).toBe("UNAUTHORIZED");
    expect(body.error.requestId).toBeTruthy();
  });
});
