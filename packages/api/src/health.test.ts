import { describe, expect, it } from "vitest";
import { fail, ok } from "./envelopes";
import { getHealthReport } from "./health";

describe("@rv/api health and envelopes", () => {
  it("reports ok when both database and storage checks pass", async () => {
    const report = await getHealthReport({
      checkDb: async () => ({ status: "connected", latencyMs: 3 }),
      checkStorage: async () => ({ status: "ok", provider: "local" }),
      version: "0.1.0",
    });

    expect(report.status).toBe("ok");
    expect(report.checks.app).toBe("ok");
    expect(report.checks.database.status).toBe("connected");
    expect(report.checks.database.latencyMs).toBe(3);
    expect(report.checks.storage).toEqual({ status: "ok", provider: "local" });
  });

  it("reports degraded when database or storage is unavailable", async () => {
    const dbDown = await getHealthReport({
      checkDb: async () => ({ status: "unconfigured" }),
      checkStorage: async () => ({ status: "ok", provider: "local" }),
    });
    expect(dbDown.status).toBe("degraded");
    expect(dbDown.checks.database.status).toBe("unconfigured");

    const storageDown = await getHealthReport({
      checkDb: async () => ({ status: "connected", latencyMs: 2 }),
      checkStorage: async () => ({ status: "unreachable", provider: "local" }),
    });
    expect(storageDown.status).toBe("degraded");
    expect(storageDown.checks.storage?.status).toBe("unreachable");
  });

  it("creates standardized success and error envelopes", () => {
    expect(ok({ id: "1" }, { totalCount: 1 })).toEqual({
      data: { id: "1" },
      meta: { totalCount: 1 },
    });

    expect(fail("NOT_FOUND", "Resource not found", "req-123")).toEqual({
      error: {
        code: "NOT_FOUND",
        message: "Resource not found",
        requestId: "req-123",
      },
    });
  });
});
