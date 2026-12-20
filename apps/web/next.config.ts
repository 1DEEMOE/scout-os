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

/**
 * Render's builder reports the HOST's core count (47 in the failed deploys), so Next.js started 47 page-data workers inside a memory-limited
 * build container (~0.5 GB each) and the build ended silently at "Collecting page data". Bound the worker count explicitly. WOS_BUILD_CPUS is
 * canonical; NEXT_BUILD_CPUS (the name main introduced) is still honoured so neither deployment setting stops working. Default 2, clamped 1-8.
 * Build parallelism only; no runtime effect.
 */
const requestedCpus = Number.parseInt(process.env.WOS_BUILD_CPUS ?? process.env.NEXT_BUILD_CPUS ?? "2", 10);
const BUILD_CPUS = Math.max(1, Math.min(8, Number.isFinite(requestedCpus) && requestedCpus > 0 ? requestedCpus : 2));

const config: NextConfig = {
  experimental: { cpus: BUILD_CPUS },
  transpilePackages: ["@wos/core", "@wos/db"],
  serverExternalPackages: ["pg", "pino", "@opentelemetry/sdk-node"],
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: SECURITY_HEADERS }];
  },
};

export default config;
