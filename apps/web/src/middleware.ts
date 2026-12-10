import { NextResponse, type NextRequest } from "next/server";
import { buildCsp, generateCspNonce, needsCsp } from "@/server/csp";
import { decideGate } from "@/server/staging-gate";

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
export async function middleware(req: NextRequest) {
  const gate = await decideGate(req.nextUrl.pathname, req.method, req.headers.get("authorization"), process.env as Record<string, string | undefined>);
  if (gate.action === "deny") {
    return new NextResponse(gate.reason === "staging_boundary_violation" ? "Staging boundary violated: a forbidden provider or credential is configured. All requests are refused."
      : gate.reason === "gate_misconfigured"
      ? "Staging access gate is enabled but not configured. All requests are refused."
      : "This deployment runs in a relaxed (mock / no-email-verification) mode without the staging access gate. All requests are refused.", { status: 503, headers: { "cache-control": "no-store" } });
  }
  if (gate.action === "challenge") {
    return new NextResponse("Authentication required.", { status: 401, headers: { "www-authenticate": 'Basic realm="Nodwright staging", charset="UTF-8"', "cache-control": "no-store" } });
  }
  const privateDeploy = process.env.WOS_STAGING_GATE === "on" || process.env.WOS_DEPLOY_ENV === "staging";
  const noindex = (r: NextResponse) => { if (privateDeploy) r.headers.set("x-robots-tag", "noindex, nofollow, noarchive"); return r; };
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
