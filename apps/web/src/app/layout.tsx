import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import type { Metadata } from "next";
import { headers } from "next/headers";
import type { ReactNode } from "react";
import { CspNonceBridge } from "@/components/csp-nonce-bridge";
import { I18nProvider } from "@/i18n";
import "./globals.css";

export const metadata: Metadata = {
  title: "ResourceVault",
  description: "Free, open-source, self-host-first resource management platform.",
};

export default async function RootLayout({ children }: { readonly children: ReactNode }) {
  // Reading request headers guarantees dynamic per-request rendering so Next.js 16
  // attaches the proxy-generated CSP nonce to every SSR/RSC script tag.
  const requestHeaders = await headers();
  const nonce = requestHeaders.get("x-nonce") ?? undefined;

  return (
    <html lang="en" className="dark">
      <body className="min-h-screen bg-[#171717] text-[#FAFAFA] antialiased">
        <CspNonceBridge nonce={nonce} />
        <I18nProvider>{children}</I18nProvider>
      </body>
    </html>
  );
}
