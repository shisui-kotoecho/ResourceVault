import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  agentRules: false,
  experimental: {
    agentUpgrade: false,
  },
  transpilePackages: [
    "@rv/types",
    "@rv/config",
    "@rv/validation",
    "@rv/database",
    "@rv/storage",
    "@rv/auth",
    "@rv/api",
    "@rv/ui",
  ],
  serverExternalPackages: ["pg", "nodemailer", "@electric-sql/pglite"],
  async headers() {
    // Note: Per-request nonce-based Content-Security-Policy is emitted dynamically
    // by `src/proxy.ts` (while export/attachment downloads emit `default-src 'none'; sandbox`).
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          { key: "X-Permitted-Cross-Domain-Policies", value: "none" },
        ],
      },
    ];
  },
};

export default nextConfig;
