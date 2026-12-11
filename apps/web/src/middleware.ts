import { NextResponse, type NextRequest } from "next/server";
import { buildCsp, generateCspNonce, needsCsp } from "@/server/csp";
import { GateThrottle, clientKeyFrom, gateRequest } from "@/server/staging-gate";
import { isStagingEnv } from "@/server/staging-forbidden";

/**
 * 1. Staging access gate (see server/staging-gate.ts). Runs on EVERY request, including /api/* and static files, so a gated deployment has
 *    no unauthenticated surface except the health check. With the gate off (the default) it allows everything and nothing changes.
 * 2. Per-request nonce Content-Security-Policy on every HTML route (Phase 2 follow-up: the static CSP covered framing but not script sources).
 *
 * The CSP is set twice with the same nonce:
 * - as a REQUEST header, so Next.js picks the nonce up and stamps it on the framework's own scripts (app-render reads the incoming CSP
 *   header), and server components (the root layout's theme-boot script) can read it;
 * - as the RESPONSE header browsers enforce.
 *
 * API routes and static assets are out of scope for the CSP only (they return JSON/XML/files, never HTML, and avoiding a nonce per chunk is
 * cheap). The matcher is therefore "everything", and needsCsp() in server/csp.ts keeps the previous exclusion list exactly.
 */
const throttle = new GateThrottle();
/** Every response of a private deployment (200, 401, 429, 503, health): never indexed, never cached by a browser or shared cache, HTTPS only, no referrer. */
const isPrivateDeploy = () => process.env.WOS_STAGING_GATE === "on" || isStagingEnv(process.env.WOS_DEPLOY_ENV);
const privateHeaders = <T extends NextResponse>(r: T): T => {
  if (!isPrivateDeploy()) return r;
  r.headers.set("x-robots-tag", "noindex, nofollow, noarchive");
  r.headers.set("cache-control", "private, no-store, max-age=0");
  r.headers.set("strict-transport-security", "max-age=31536000");
  r.headers.set("referrer-policy", "no-referrer");
  return r;
};
const refuse = (body: string, status: number, extra: Record<string, string> = {}) => privateHeaders(new NextResponse(body, { status, headers: { "cache-control": "no-store", ...extra } }));

export async function middleware(req: NextRequest) {
  const env = process.env as Record<string, string | undefined>;
  const gate = await gateRequest(req.nextUrl.pathname, req.method, req.headers.get("authorization"), env,
    { clientKey: clientKeyFrom(req.headers.get("x-forwarded-for"), Number(env.WOS_TRUSTED_PROXY_HOPS ?? "1") || 1), forwardedProto: req.headers.get("x-forwarded-proto"), now: Date.now() }, throttle);
  if (gate.action === "deny") {
    return refuse(gate.reason === "staging_boundary_violation" ? "Staging boundary violated: a forbidden provider or credential is configured. All requests are refused."
      : gate.reason === "gate_misconfigured" ? "Staging access gate is enabled but not configured. All requests are refused."
      : gate.reason === "tls_required" ? "HTTPS is required."
      : "This deployment runs in a relaxed (mock / no-email-verification) mode without the staging access gate. All requests are refused.", gate.reason === "tls_required" ? 403 : 503);
  }
  if (gate.action === "limited") return refuse("Too many failed attempts. Try again later.", 429, { "retry-after": String(gate.retryAfter) });
  if (gate.action === "challenge") return refuse("Authentication required.", 401, { "www-authenticate": 'Basic realm="Nodwright staging", charset="UTF-8"' });
  const noindex = <T extends NextResponse>(r: T) => privateHeaders(r);
  if (!needsCsp(req.nextUrl.pathname)) return noindex(NextResponse.next());
  const nonce = generateCspNonce();
  const csp = buildCsp(nonce, process.env.NODE_ENV !== "production");
  const requestHeaders = new Headers(req.headers);
  requestHeaders.set("content-security-policy", csp);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("content-security-policy", csp);
  return noindex(response);
}

export const config = {
  matcher: "/:path*",
};
