"use client";

import { useEffect } from "react";

interface CspNonceBridgeProps {
  readonly nonce?: string;
}

declare global {
  // Read by Radix UI's `react-remove-scroll` / `react-style-singleton` via `get-nonce`
  // so dynamically injected scroll-lock `<style>` tags carry the per-request CSP nonce.
  var __webpack_nonce__: string | undefined;
}

/**
 * Propagates the server-generated per-request CSP nonce into `globalThis.__webpack_nonce__`
 * so Radix UI runtime style-singletons attach `nonce="..."` to injected `<style>` tags
 * without requiring `'unsafe-inline'` in production `style-src`.
 */
export function CspNonceBridge({ nonce }: CspNonceBridgeProps) {
  if (typeof window !== "undefined" && nonce) {
    globalThis.__webpack_nonce__ = nonce;
  }

  useEffect(() => {
    if (nonce) {
      globalThis.__webpack_nonce__ = nonce;
    }
  }, [nonce]);

  return null;
}
