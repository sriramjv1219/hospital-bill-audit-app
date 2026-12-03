import type { NextConfig } from "next";

/**
 * Baseline security headers sent on every route (security-design.md; Bolt 1a).
 * Route handlers add `Cache-Control: no-store` themselves through the boundary wrapper.
 */
const baselineSecurityHeaders = [
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains",
  },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
];

const nextConfig: NextConfig = {
  // `experimental.agentFeedback` is deliberately absent: it stays off (team practice, TS-9, NFR21.1).
  poweredByHeader: false,
  // The staff sign-in library and its two dependencies ship only as ES modules; listing them lets
  // `next/jest` compile them for the test runner too (rules-access Bolt 12, TS-2).
  transpilePackages: ["openid-client", "oauth4webapi", "jose"],
  cacheComponents: true,
  partialPrefetching: true,
  experimental: {
    agentUpgrade: "security",
  },
  async headers() {
    return [{ source: "/:path*", headers: baselineSecurityHeaders }];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
