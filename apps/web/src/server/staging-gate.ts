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
 *    answers 503 to everything but the health check, unless WOS_ALLOW_PUBLIC_RELAXED_MODE=yes is set AND APP_ORIGIN is a loopback host (a local test run). On any real hostname the override is ignored.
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
  APP_ORIGIN?: string;
  /** "staging" makes the gate mandatory: without WOS_STAGING_GATE=on and a strong password every request but the health check is refused. */
  WOS_DEPLOY_ENV?: string;
}
export type GateDecision = { action: "allow" } | { action: "challenge" } | { action: "deny"; reason: "gate_misconfigured" | "relaxed_mode_without_gate" | "staging_boundary_violation" };

/**
 * Staging web boundary (mirrors the worker boundary, finding F03). With WOS_DEPLOY_ENV=staging and WOS_MOCK_MODE=0 (needed so verification email can be
 * delivered) the only provider that may be configured is SMTP, and only together with a non-empty recipient allow-list. Anything that could reach a
 * customer, a paid API, a payment processor, federated sign-in or a privileged database role makes every request (but the health check) answer 503.
 */
export const FORBIDDEN_ON_STAGING_WEB = [
  "DATABASE_URL_OWNER", "DATABASE_URL_ADMIN", "ANTHROPIC_API_KEY", "AI_ANSWERS_PROVIDER", "POSTMARK_SERVER_TOKEN", "MAIL_WEBHOOK_SECRET",
  "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET",
  "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "STRIPE_PRICE_ID", "STRIPE_PRICE_PLAN_MAP",
  "WOS_BROADBAND_DATA_URL", "WOS_PERMITS_FEED_URL", "WOS_SOLAR_DATA_URL", "SIGNAL_INGEST_DATABASE_URL", "SIGNAL_RECONCILER_DATABASE_URL", "SAM_GOV_API_KEY",
] as const;
export function stagingBoundaryViolations(env: GateEnv & Record<string, string | undefined>): string[] {
  const v: string[] = [];
  for (const k of FORBIDDEN_ON_STAGING_WEB) if ((env[k] ?? "").trim() !== "") v.push(`${k} must not be set on staging`);
  if ((env.SMTP_URL ?? "").trim() !== "" && (env.WOS_MAIL_ALLOWED_RECIPIENTS ?? "").split(",").every((x) => !x.trim())) v.push("SMTP_URL requires a non-empty WOS_MAIL_ALLOWED_RECIPIENTS");
  return v;
}

export const MIN_GATE_PASSWORD = 16;
const DEFAULT_USER = "staging";

export const isHealthCheck = (path: string, method: string) => path === "/api/healthz" && (method === "GET" || method === "HEAD");
/** The test-only override counts ONLY when the app's own origin is a loopback host. A deployment reachable under any real hostname ignores it, so the flag cannot make a public mock deployment answer requests even if it is set by mistake. */
export const isLoopbackOrigin = (origin: string | undefined) => { try { const h = new URL(origin ?? "").hostname; return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h.endsWith(".localhost"); } catch { return false; } };
export const relaxedOverrideHonoured = (env: GateEnv) => env.WOS_ALLOW_PUBLIC_RELAXED_MODE === "yes" && isLoopbackOrigin(env.APP_ORIGIN);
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

export async function decideGate(path: string, method: string, authorization: string | null, env: GateEnv & Record<string, string | undefined>): Promise<GateDecision> {
  const production = env.NODE_ENV === "production";
  const gateOn = env.WOS_STAGING_GATE === "on";
  if (!gateOn && env.WOS_DEPLOY_ENV === "staging") return isHealthCheck(path, method) ? { action: "allow" } : { action: "deny", reason: "gate_misconfigured" };
  if (!gateOn) {
    if (production && relaxedModeRequested(env) && !relaxedOverrideHonoured(env)) {
      return isHealthCheck(path, method) ? { action: "allow" } : { action: "deny", reason: "relaxed_mode_without_gate" };
    }
    return { action: "allow" };
  }
  const password = env.WOS_STAGING_GATE_PASSWORD ?? "";
  if (password.length < MIN_GATE_PASSWORD) return isHealthCheck(path, method) ? { action: "allow" } : { action: "deny", reason: "gate_misconfigured" };
  if (isHealthCheck(path, method)) return { action: "allow" };
  if (env.WOS_DEPLOY_ENV === "staging" && stagingBoundaryViolations(env).length > 0) return { action: "deny", reason: "staging_boundary_violation" };
  const given = parseBasic(authorization);
  if (!given) return { action: "challenge" };
  const [userOk, passOk] = await Promise.all([safeEqual(given.user, env.WOS_STAGING_GATE_USER || DEFAULT_USER), safeEqual(given.password, password)]);
  return userOk && passOk ? { action: "allow" } : { action: "challenge" };
}
