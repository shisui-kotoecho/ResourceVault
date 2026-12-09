export interface BuildCspOptions {
  readonly nonce: string;
  readonly isProd: boolean;
  readonly appUrl?: string;
}

const SANDBOXED_API_ROUTE_PATTERN =
  /^\/api\/v1\/(?:workspaces\/[^/]+\/(?:export|attachments\/[^/]+\/download)|profile\/avatar)\/?$/;

/**
 * Returns true for routes that intentionally emit their own ultra-strict
 * `Content-Security-Policy: default-src 'none'; sandbox` header.
 */
export function isSandboxedContentRoute(pathname: string): boolean {
  return SANDBOXED_API_ROUTE_PATTERN.test(pathname);
}

/**
 * Generates a cryptographically strong 128-bit base64 nonce using Web Crypto
 * (compatible with both Node.js and Next.js proxy runtimes).
 */
export function generateCspNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

/**
 * Builds the strict per-request nonce-based Content-Security-Policy for HTML pages.
 *
 * Production guarantees:
 * - Zero `'unsafe-inline'` in `script-src` (uses cryptographic per-request `'nonce-...'` + `'strict-dynamic'`).
 * - Zero `'unsafe-eval'` in production.
 * - Zero `'unsafe-inline'` in `style-src-elem` (external stylesheets + nonced style tags only).
 */
export function buildPageContentSecurityPolicy(options: BuildCspOptions): string {
  const { nonce, isProd, appUrl = "" } = options;
  const isHttpsProd = isProd && appUrl.trim().startsWith("https://");

  const scriptSrc = isProd
    ? `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`
    : `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' 'unsafe-eval'`;

  const styleSrc = isProd
    ? `style-src 'self' 'nonce-${nonce}'`
    : `style-src 'self' 'unsafe-inline'`;

  const directives = [
    "default-src 'self'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    scriptSrc,
    styleSrc,
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "media-src 'self'",
    "worker-src 'self' blob:",
    ...(isHttpsProd ? ["upgrade-insecure-requests"] : []),
  ];

  return directives.join("; ");
}

/**
 * Minimal ultra-strict CSP for JSON API endpoints (zero scripts, zero styles, zero framing).
 */
export const API_JSON_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'";
