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
import { STAGING_FORBIDDEN_COMMON, isStagingEnv, parseAllowList } from "./staging-forbidden";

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
export type GateDecision = { action: "allow" } | { action: "challenge" } | { action: "deny"; reason: "gate_misconfigured" | "relaxed_mode_without_gate" | "staging_boundary_violation" | "tls_required" };

/**
 * Staging web boundary (mirrors the worker boundary, finding F03). With WOS_DEPLOY_ENV=staging and WOS_MOCK_MODE=0 (needed so verification email can be
 * delivered) the only provider that may be configured is SMTP, and only together with a non-empty recipient allow-list. Anything that could reach a
 * customer, a paid API, a payment processor, federated sign-in or a privileged database role makes every request (but the health check) answer 503.
 */
export const FORBIDDEN_ON_STAGING_WEB = STAGING_FORBIDDEN_COMMON;
export function stagingBoundaryViolations(env: GateEnv & Record<string, string | undefined>): string[] {
  const v: string[] = [];
  for (const k of FORBIDDEN_ON_STAGING_WEB) if ((env[k] ?? "").trim() !== "") v.push(`${k} must not be set on staging`);
  if ((env.SMTP_URL ?? "").trim() !== "") {
    const al = parseAllowList(env.WOS_MAIL_ALLOWED_RECIPIENTS);
    if (al.list.length === 0 && al.invalid.length === 0) v.push("SMTP_URL requires a non-empty WOS_MAIL_ALLOWED_RECIPIENTS");
  }
  if (env.WOS_MAIL_ALLOWED_RECIPIENTS !== undefined) { const al = parseAllowList(env.WOS_MAIL_ALLOWED_RECIPIENTS); if (al.invalid.length) v.push("WOS_MAIL_ALLOWED_RECIPIENTS must be single email addresses separated by commas (no names, wildcards or domains)"); }
  for (const k of ["APP_ORIGIN", "BETTER_AUTH_URL"] as const) { const x = (env[k] ?? "").trim(); if (x && !x.startsWith("https://") && !isLoopbackOrigin(x)) v.push(`${k} must be an https URL on staging`); }
  if (!(env.APP_ORIGIN ?? "").trim()) v.push("APP_ORIGIN is required on staging");
  if (env.WOS_ALLOW_PUBLIC_RELAXED_MODE === "yes") v.push("WOS_ALLOW_PUBLIC_RELAXED_MODE must not be enabled on staging");
  return v;
}

export const MIN_GATE_PASSWORD = 20;
/** A usable staging password: at least 20 characters with at least 12 distinct ones, so "aaaaaaaa..." or a repeated word cannot pass. Generate it in a password manager. */
export const gatePasswordStrong = (p: string) => p.length >= MIN_GATE_PASSWORD && new Set(p).size >= 12;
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
  if (!gateOn && isStagingEnv(env.WOS_DEPLOY_ENV)) return isHealthCheck(path, method) ? { action: "allow" } : { action: "deny", reason: "gate_misconfigured" };
  if (!gateOn) {
    if (production && relaxedModeRequested(env) && !relaxedOverrideHonoured(env)) {
      return isHealthCheck(path, method) ? { action: "allow" } : { action: "deny", reason: "relaxed_mode_without_gate" };
    }
    return { action: "allow" };
  }
  const password = env.WOS_STAGING_GATE_PASSWORD ?? "";
  if (!gatePasswordStrong(password)) return isHealthCheck(path, method) ? { action: "allow" } : { action: "deny", reason: "gate_misconfigured" };
  if (isHealthCheck(path, method)) return { action: "allow" };
  if (isStagingEnv(env.WOS_DEPLOY_ENV) && stagingBoundaryViolations(env).length > 0) return { action: "deny", reason: "staging_boundary_violation" };
  const given = parseBasic(authorization);
  if (!given) return { action: "challenge" };
  const [userOk, passOk] = await Promise.all([safeEqual(given.user, env.WOS_STAGING_GATE_USER || DEFAULT_USER), safeEqual(given.password, password)]);
  return userOk && passOk ? { action: "allow" } : { action: "challenge" };
}

/**
 * Failed-attempt protection (review P0). Per client: 5 wrong credentials inside 15 minutes lock that client out for 15 minutes (HTTP 429, even
 * for the correct password). Across all clients: 100 wrong credentials inside 15 minutes lock EVERY client out for 15 minutes, which defeats
 * address rotation (it can also lock the owner out for 15 minutes; that is the fail-closed price for a private site). In-memory per instance:
 * valid for the single-instance private staging service (Render restarts clear it; a missing header is not a failure).
 */
export class GateThrottle {
  private per = new Map<string, { fails: number[]; lockedUntil: number }>();
  private global: number[] = [];
  private globalLockedUntil = 0;
  constructor(private readonly o = { maxFailures: 5, windowMs: 15 * 60_000, lockMs: 15 * 60_000, globalMax: 100, maxKeys: 5000 }) {}
  /** Seconds the client must wait (0 = may try). */
  retryAfter(key: string, now: number): number {
    const until = Math.max(this.globalLockedUntil, this.per.get(key)?.lockedUntil ?? 0);
    return until > now ? Math.ceil((until - now) / 1000) : 0;
  }
  fail(key: string, now: number): void {
    const e = this.per.get(key) ?? { fails: [], lockedUntil: 0 };
    e.fails = [...e.fails.filter((t) => now - t < this.o.windowMs), now];
    if (e.fails.length >= this.o.maxFailures) e.lockedUntil = now + this.o.lockMs;
    this.per.delete(key); this.per.set(key, e);
    if (this.per.size > this.o.maxKeys) this.per.delete(this.per.keys().next().value as string);
    this.global = [...this.global.filter((t) => now - t < this.o.windowMs), now];
    if (this.global.length >= this.o.globalMax) this.globalLockedUntil = now + this.o.lockMs;
  }
  succeed(key: string): void { const e = this.per.get(key); if (e && e.lockedUntil === 0) this.per.delete(key); }
}

export type GateOutcome = GateDecision | { action: "limited"; retryAfter: number };
export interface GateRequestContext { clientKey: string; forwardedProto: string | null; now: number }
const gateTlsRequired = (env: GateEnv) => env.WOS_STAGING_GATE === "on" && !isLoopbackOrigin(env.APP_ORIGIN);

/** decideGate plus the two request-level controls: HTTPS only (behind Render's TLS edge, which sets x-forwarded-proto) and failed-attempt lockout. */
export async function gateRequest(path: string, method: string, authorization: string | null, env: GateEnv & Record<string, string | undefined>, ctx: GateRequestContext, throttle: GateThrottle): Promise<GateOutcome> {
  const d = await decideGate(path, method, authorization, env);
  if (d.action === "deny" || isHealthCheck(path, method) || env.WOS_STAGING_GATE !== "on") return d;
  if (gateTlsRequired(env) && (ctx.forwardedProto ?? "").toLowerCase() !== "https") return { action: "deny", reason: "tls_required" };
  const wait = throttle.retryAfter(ctx.clientKey, ctx.now);
  if (wait > 0) return { action: "limited", retryAfter: wait };
  if (d.action === "challenge" && authorization) throttle.fail(ctx.clientKey, ctx.now);   // credentials (even malformed ones) were offered and were wrong; a missing header is just the browser's first request
  else if (d.action === "allow") throttle.succeed(ctx.clientKey);
  return d;
}

/** Client key from X-Forwarded-For, honouring the number of trusted proxy hops (Render's edge appends the real address as the LAST entry). */
export function clientKeyFrom(xff: string | null, hops: number): string {
  const parts = (xff ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  if (parts.length === 0) return "unknown";
  return parts[Math.max(0, parts.length - Math.max(1, hops))] ?? "unknown";
}
