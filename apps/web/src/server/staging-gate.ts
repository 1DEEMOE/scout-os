/**
 * Private-staging access gate. Pure decision function (runs in the middleware runtime: WebCrypto only, no Node APIs).
 *
 * WHY: staging runs with WOS_MOCK_MODE=1 and email verification off. That must never be reachable by the open internet. Render's
 * inbound IP rules for web services need a Scale/Enterprise workspace, so this gate is the free, enforceable alternative.
 *
 * WHAT IT COVERS: every request the middleware sees: pages, /api/* (tRPC, auth, webhooks), /_next/static, images, files. The only
 * exception is GET/HEAD /api/healthz (Render's health check needs it; its public body is just `{ ok }`).
 *
 * FAIL CLOSED:
 *  - WOS_STAGING_GATE=on needs WOS_STAGING_GATE_PASSWORD of at least 16 characters; otherwise every request (but the health check) gets 503.
 *  - In production, a deliberately relaxed deployment (WOS_MOCK_MODE=1, or WOS_REQUIRE_EMAIL_VERIFICATION=0 set explicitly) WITHOUT the gate
 *    answers 503 to everything but the health check, unless the owner sets WOS_ALLOW_PUBLIC_RELAXED_MODE=yes on purpose.
 *    An unset WOS_REQUIRE_EMAIL_VERIFICATION is not treated as relaxed, so existing deployments are unaffected.
 * Credentials are HTTP Basic: the browser asks once and re-sends them to every same-origin request. The password lives only in the
 * service's environment; comparison hashes both sides and compares in constant time.
 */
export interface GateEnv {
  NODE_ENV?: string;
  WOS_STAGING_GATE?: string;
  WOS_STAGING_GATE_USER?: string;
  WOS_STAGING_GATE_PASSWORD?: string;
  WOS_MOCK_MODE?: string;
  WOS_REQUIRE_EMAIL_VERIFICATION?: string;
  WOS_ALLOW_PUBLIC_RELAXED_MODE?: string;
}
export type GateDecision = { action: "allow" } | { action: "challenge" } | { action: "deny"; reason: "gate_misconfigured" | "relaxed_mode_without_gate" };

export const MIN_GATE_PASSWORD = 16;
const DEFAULT_USER = "staging";

export const isHealthCheck = (path: string, method: string) => path === "/api/healthz" && (method === "GET" || method === "HEAD");
export const relaxedModeRequested = (env: GateEnv) => env.WOS_MOCK_MODE === "1" || env.WOS_REQUIRE_EMAIL_VERIFICATION === "0";

async function digest(s: string): Promise<Uint8Array> { return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))); }
async function safeEqual(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([digest(a), digest(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i]! ^ y[i]!;
  return diff === 0;
}
function parseBasic(header: string | null): { user: string; password: string } | null {
  if (!header || !/^basic /i.test(header)) return null;
  try {
    const decoded = new TextDecoder().decode(Uint8Array.from(atob(header.slice(6).trim()), (c) => c.charCodeAt(0)));
    const i = decoded.indexOf(":");
    return i < 0 ? null : { user: decoded.slice(0, i), password: decoded.slice(i + 1) };
  } catch { return null; }
}

export async function decideGate(path: string, method: string, authorization: string | null, env: GateEnv): Promise<GateDecision> {
  const production = env.NODE_ENV === "production";
  const gateOn = env.WOS_STAGING_GATE === "on";
  if (!gateOn) {
    if (production && relaxedModeRequested(env) && env.WOS_ALLOW_PUBLIC_RELAXED_MODE !== "yes") {
      return isHealthCheck(path, method) ? { action: "allow" } : { action: "deny", reason: "relaxed_mode_without_gate" };
    }
    return { action: "allow" };
  }
  const password = env.WOS_STAGING_GATE_PASSWORD ?? "";
  if (password.length < MIN_GATE_PASSWORD) return isHealthCheck(path, method) ? { action: "allow" } : { action: "deny", reason: "gate_misconfigured" };
  if (isHealthCheck(path, method)) return { action: "allow" };
  const given = parseBasic(authorization);
  if (!given) return { action: "challenge" };
  const [userOk, passOk] = await Promise.all([safeEqual(given.user, env.WOS_STAGING_GATE_USER || DEFAULT_USER), safeEqual(given.password, password)]);
  return userOk && passOk ? { action: "allow" } : { action: "challenge" };
}
