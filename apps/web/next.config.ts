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

// Render's build host exposes every CPU of its machine (the failed deploy logged
// "Collecting page data using 47 workers"), and each page-data worker holds
// ~0.5 GB. Cap build parallelism to keep the build well under memory limits.
// Override with NEXT_BUILD_CPUS if a bigger build machine is ever used.
const buildCpus = Number(process.env.NEXT_BUILD_CPUS) > 0 ? Number(process.env.NEXT_BUILD_CPUS) : 2;

const config: NextConfig = {
  transpilePackages: ["@wos/core", "@wos/db"],
  serverExternalPackages: ["pg", "pino", "@opentelemetry/sdk-node"],
  poweredByHeader: false,
  experimental: { cpus: buildCpus },
  async headers() {
    return [{ source: "/:path*", headers: SECURITY_HEADERS }];
  },
};

export default config;
