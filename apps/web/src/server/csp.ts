/**
 * Content-Security-Policy construction, shared by the middleware (which sets
 * the header per request) and the root layout (which needs the same nonce for
 * its theme-boot inline script).
 *
 * Why nonce + strict-dynamic: the previous static CSP only blocked framing and
 * forms; it put no limit on where scripts could come from. A nonce lets the
 * framework's own scripts and the theme boot script run while injected inline
 * or third-party scripts are refused outright. 'unsafe-inline' in script-src
 * would defeat that, so it only ever appears in development (HMR overlay).
 *
 * Styles keep 'unsafe-inline' because components use style attributes; styles
 * cannot execute code, so this is the pragmatic trade-off.
 */

const CSP_NONCE_RE = /'nonce-([A-Za-z0-9+/=_-]+)'/;

/** Extracts the nonce from a CSP header value (the request header middleware set). */
export function nonceFromCsp(cspHeader: string | null | undefined): string | undefined {
  if (!cspHeader) return undefined;
  const scriptSrc = cspHeader
    .split(";")
    .map((d) => d.trim())
    .find((d) => d.startsWith("script-src")) ?? cspHeader.split(";").map((d) => d.trim()).find((d) => d.startsWith("default-src"));
  return scriptSrc ? CSP_NONCE_RE.exec(scriptSrc)?.[1] : undefined;
}

/** WebCrypto, so this works in the middleware runtime and on the server. */
export function generateCspNonce(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The policy. `dev` relaxes scripts for the Next.js dev overlay and opens
 * connect-src to the HMR websocket; production never gets those entries.
 */
export function buildCsp(nonce: string, dev: boolean): string {
  const scriptSrc = dev ? `script-src 'nonce-${nonce}' 'strict-dynamic' 'self' 'unsafe-eval'` : `script-src 'nonce-${nonce}' 'strict-dynamic'`;
  const connectSrc = dev ? "connect-src 'self' ws: http://localhost:* ws://localhost:*" : "connect-src 'self'";
  return [
    "default-src 'self'",
    scriptSrc,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    connectSrc,
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "frame-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/**
 * Paths that get the nonce CSP. Exactly the exclusions of the matcher this replaced: APIs, static build output and public asset files
 * never carry HTML. (The middleware now matches every path so the staging gate can cover them; this keeps the CSP behavior unchanged.)
 */
const CSP_EXCLUDED = /^(?:api|_next\/static|_next\/image|brand|icons|.*\.(?:png|svg|ico|webmanifest|txt|xml|json))/;
export const needsCsp = (pathname: string): boolean => !CSP_EXCLUDED.test(pathname.slice(1));
