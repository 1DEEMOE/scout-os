import type { NextConfig } from "next";

/**
 * Security headers on every response (Phase 0 finding E-2): the approval
 * pages must not be framed by another site (clickjacking on Approve).
 *
 * Content-Security-Policy is deliberately NOT here: apps/web/src/middleware.ts
 * sets it per request with a nonce, so injected scripts are refused instead of
 * merely restricted to 'self' with 'unsafe-inline' (a nonce CSP and a static
 * CSP on the same response would both apply, and the union of their script-src
 * rules would break the framework scripts).
 */
export const SECURITY_HEADERS = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
];

const config: NextConfig = {
  transpilePackages: ["@wos/core", "@wos/db"],
  serverExternalPackages: ["pg", "pino", "@opentelemetry/sdk-node"],
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: SECURITY_HEADERS }];
  },
};

export default config;
