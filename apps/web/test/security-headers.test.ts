import { describe, expect, it } from "vitest";
import config, { SECURITY_HEADERS } from "../next.config";
import { buildCsp, generateCspNonce, nonceFromCsp } from "../src/server/csp";

// Phase 0 finding E-2: pages (especially Approvals) must not be frameable.
// Phase 2 follow-up: CSP moved to middleware with a per-request nonce so
// injected scripts are refused, not just restricted to 'self' + 'unsafe-inline'.
describe("security headers", () => {
  it("apply to every path and forbid framing", async () => {
    const rules = await config.headers!();
    expect(rules).toEqual([{ source: "/:path*", headers: SECURITY_HEADERS }]);
    const h = Object.fromEntries(SECURITY_HEADERS.map((x) => [x.key, x.value]));
    expect(h["X-Frame-Options"]).toBe("DENY");
    expect(h["X-Content-Type-Options"]).toBe("nosniff");
    // CSP must not be duplicated here; middleware owns it (two policies would
    // both apply, breaking the nonce'd framework scripts).
    expect(h["Content-Security-Policy"]).toBeUndefined();
    expect(config.poweredByHeader).toBe(false);
  });
});

describe("content security policy", () => {
  it("nonces scripts and forbids framing, without inline-script backdoors", () => {
    const nonce = generateCspNonce();
    const csp = buildCsp(nonce, false);
    expect(csp).toContain(`script-src 'nonce-${nonce}' 'strict-dynamic'`);
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("form-action 'self'");
    // No way for an injected inline script to run in production (style
    // 'unsafe-inline' is fine — styles cannot execute code).
    const scriptSrc = csp.split(";").map((d) => d.trim()).find((d) => d.startsWith("script-src"))!;
    expect(scriptSrc).not.toContain("'unsafe-inline'");
    expect(scriptSrc).not.toContain("'unsafe-eval'");
    // The layout finds the same nonce Next.js stamps on framework scripts.
    expect(nonceFromCsp(csp)).toBe(nonce);
  });

  it("dev mode relaxes scripts and connect-src for the HMR overlay only", () => {
    const dev = buildCsp(generateCspNonce(), true);
    expect(dev).toContain("'unsafe-eval'");
    expect(dev).toContain("ws://localhost:");
    const prod = buildCsp(generateCspNonce(), false);
    expect(prod).not.toContain("ws:");
  });

  it("generates distinct nonces per request", () => {
    expect(generateCspNonce()).not.toBe(generateCspNonce());
  });
});
