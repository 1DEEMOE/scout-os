import { NextResponse, type NextRequest } from "next/server";
import { buildCsp, generateCspNonce } from "@/server/csp";

/**
 * Per-request nonce Content-Security-Policy on every HTML route (Phase 2
 * follow-up: the static CSP covered framing but not script sources).
 *
 * The policy is set twice with the same nonce:
 * - as a REQUEST header, so Next.js picks the nonce up and stamps it on the
 *   framework's own scripts (app-render reads the incoming CSP header), and
 *   server components (the root layout's theme-boot script) can read it;
 * - as the RESPONSE header browsers enforce.
 *
 * API routes are out of scope: they return JSON/XML, never HTML, and CSP is
 * meaningless there. Static assets are excluded only to avoid paying a
 * middleware invocation per chunk; the HTML that loads them carries the CSP.
 */
export function middleware(req: NextRequest) {
  const nonce = generateCspNonce();
  const csp = buildCsp(nonce, process.env.NODE_ENV !== "production");
  const requestHeaders = new Headers(req.headers);
  requestHeaders.set("content-security-policy", csp);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("content-security-policy", csp);
  return response;
}

export const config = {
  matcher: [
    // Everything except APIs and static build output/public asset files.
    "/((?!api|_next/static|_next/image|brand|icons|.*\\.(?:png|svg|ico|webmanifest|txt|xml|json)).*)",
  ],
};
