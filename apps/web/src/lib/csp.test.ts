import { describe, expect, it } from "vitest";
import {
  API_JSON_CSP,
  buildPageContentSecurityPolicy,
  generateCspNonce,
  isSandboxedContentRoute,
} from "./csp";

describe("Strict Nonce-Based Content Security Policy", () => {
  it("generates unique 128-bit base64 nonces", () => {
    const a = generateCspNonce();
    const b = generateCspNonce();
    expect(a).not.toBe(b);
    expect(Buffer.from(a, "base64").byteLength).toBe(16);
  });

  it("omits unsafe-inline and unsafe-eval from production script-src and style-src", () => {
    const csp = buildPageContentSecurityPolicy({
      nonce: "abc123==",
      isProd: true,
      appUrl: "https://vault.example.com",
    });

    expect(csp).toContain("script-src 'self' 'nonce-abc123==' 'strict-dynamic'");
    expect(csp).toContain("style-src 'self' 'nonce-abc123=='");
    expect(csp).not.toContain("'unsafe-inline'");
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("upgrade-insecure-requests");
  });

  it("omits upgrade-insecure-requests on plain HTTP local production", () => {
    const csp = buildPageContentSecurityPolicy({
      nonce: "xyz789==",
      isProd: true,
      appUrl: "http://localhost:3000",
    });
    expect(csp).not.toContain("upgrade-insecure-requests");
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).not.toContain("'unsafe-inline'");
  });

  it("preserves sandboxed download and export route exclusions", () => {
    expect(
      isSandboxedContentRoute("/api/v1/workspaces/01960000-0000-7000-8000-000000000001/export"),
    ).toBe(true);
    expect(
      isSandboxedContentRoute(
        "/api/v1/workspaces/01960000-0000-7000-8000-000000000001/attachments/01960000-0000-7000-8000-000000000002/download",
      ),
    ).toBe(true);
    expect(isSandboxedContentRoute("/api/v1/me")).toBe(false);
    expect(isSandboxedContentRoute("/sign-in")).toBe(false);
    expect(API_JSON_CSP).toContain("default-src 'none'");
  });
});
