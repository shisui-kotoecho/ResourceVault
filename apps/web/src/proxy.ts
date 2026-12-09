import { NextResponse, type NextRequest } from "next/server";
import {
  API_JSON_CSP,
  buildPageContentSecurityPolicy,
  generateCspNonce,
  isSandboxedContentRoute,
} from "./lib/csp";

export function proxy(request: NextRequest): NextResponse {
  const { pathname } = request.nextUrl;

  // Preserve dedicated `default-src 'none'; sandbox` CSP emitted by export & attachment downloads
  if (isSandboxedContentRoute(pathname)) {
    return NextResponse.next();
  }

  // JSON API endpoints receive an ultra-strict non-rendering CSP
  if (pathname.startsWith("/api/")) {
    const response = NextResponse.next();
    response.headers.set("Content-Security-Policy", API_JSON_CSP);
    return response;
  }

  const nonce = generateCspNonce();
  const cspHeader = buildPageContentSecurityPolicy({
    nonce,
    isProd: process.env.NODE_ENV === "production",
    appUrl: process.env.APP_URL,
  });

  // Forward nonce + CSP on the request so Next.js 16 automatically attaches `nonce="..."`
  // to all SSR/RSC hydration and framework `<script>` tags.
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", cspHeader);

  const response = NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });

  response.headers.set("Content-Security-Policy", cspHeader);
  return response;
}

export const config = {
  matcher: [
    {
      source: "/((?!_next/static|_next/image|favicon\\.ico).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
