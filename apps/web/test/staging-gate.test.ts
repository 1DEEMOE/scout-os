import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { middleware } from "../src/middleware";
import { needsCsp } from "../src/server/csp";
import { decideGate, MIN_GATE_PASSWORD } from "../src/server/staging-gate";

const PASSWORD = "correct-horse-battery-staple-9";
const basic = (u: string, p: string) => `Basic ${Buffer.from(`${u}:${p}`).toString("base64")}`;
const gated = { NODE_ENV: "production", WOS_STAGING_GATE: "on", WOS_STAGING_GATE_PASSWORD: PASSWORD, WOS_MOCK_MODE: "1", WOS_REQUIRE_EMAIL_VERIFICATION: "0" };
const PATHS = ["/", "/login", "/orgs/00000000-0000-4000-8000-000000000001/scout/intelligence", "/api/trpc/scout.icpGet", "/api/auth/sign-up/email", "/api/webhooks/mail/gmail", "/api/orgs/x", "/api/front-desk/x", "/_next/static/chunks/app.js", "/_next/image", "/brand/logo.svg", "/favicon.ico", "/robots.txt", "/manifest.webmanifest"];

describe("staging gate decision", () => {
  it("gate off, normal deployment: allows everything (existing behavior unchanged)", async () => {
    for (const env of [{}, { NODE_ENV: "production" }, { NODE_ENV: "production", WOS_REQUIRE_EMAIL_VERIFICATION: "1" }, { NODE_ENV: "development", WOS_MOCK_MODE: "1" }]) for (const p of PATHS) expect(await decideGate(p, "GET", null, env)).toEqual({ action: "allow" });
  });
  it("gate on: every path and method needs the exact credentials; only GET/HEAD /api/healthz is open", async () => {
    for (const p of PATHS) for (const m of ["GET", "POST"]) {
      expect(await decideGate(p, m, null, gated), `${m} ${p}`).toEqual({ action: "challenge" });
      expect(await decideGate(p, m, basic("staging", "wrong-password-0000"), gated)).toEqual({ action: "challenge" });
      expect(await decideGate(p, m, basic("other", PASSWORD), gated)).toEqual({ action: "challenge" });
      expect(await decideGate(p, m, basic("staging", PASSWORD), gated)).toEqual({ action: "allow" });
    }
    for (const m of ["GET", "HEAD"]) expect(await decideGate("/api/healthz", m, null, gated)).toEqual({ action: "allow" });
    expect(await decideGate("/api/healthz", "POST", null, gated)).toEqual({ action: "challenge" });
    expect(await decideGate("/api/healthz/extra", "GET", null, gated)).toEqual({ action: "challenge" });
    expect(await decideGate("/api/healthz2", "GET", null, gated)).toEqual({ action: "challenge" });
  });
  it("rejects malformed credentials without throwing", async () => {
    for (const h of ["", "Basic", "Basic !!!not-base64", "Bearer abc", `Basic ${Buffer.from("no-colon").toString("base64")}`, basic("staging", ""), basic("", PASSWORD)]) expect(await decideGate("/", "GET", h, gated)).toEqual({ action: "challenge" });
  });
  it("custom user name; password containing a colon works", async () => {
    const env = { ...gated, WOS_STAGING_GATE_USER: "dee", WOS_STAGING_GATE_PASSWORD: "pass:with:colons-123456" };
    expect(await decideGate("/", "GET", basic("dee", "pass:with:colons-123456"), env)).toEqual({ action: "allow" });
    expect(await decideGate("/", "GET", basic("staging", "pass:with:colons-123456"), env)).toEqual({ action: "challenge" });
  });
  it("fails closed: gate on with a missing or short password refuses everything except the health check", async () => {
    for (const pw of [undefined, "", "x".repeat(MIN_GATE_PASSWORD - 1)]) {
      const env = { ...gated, WOS_STAGING_GATE_PASSWORD: pw };
      for (const p of PATHS) expect(await decideGate(p, "GET", basic("staging", pw ?? ""), env), `${pw}`).toEqual({ action: "deny", reason: "gate_misconfigured" });
      expect(await decideGate("/api/healthz", "GET", null, env)).toEqual({ action: "allow" });
    }
    expect(await decideGate("/", "GET", null, { ...gated, WOS_STAGING_GATE: "ON" })).toEqual({ action: "deny", reason: "relaxed_mode_without_gate" });   // only the exact value "on" enables the gate; a typo does not silently open the app
  });
  it("relaxed mode (mock / email verification off) in production without the gate is refused, unless explicitly overridden", async () => {
    for (const relaxed of [{ WOS_MOCK_MODE: "1" }, { WOS_REQUIRE_EMAIL_VERIFICATION: "0" }, { WOS_MOCK_MODE: "1", WOS_REQUIRE_EMAIL_VERIFICATION: "0" }]) {
      const env = { NODE_ENV: "production", ...relaxed };
      for (const p of PATHS) expect(await decideGate(p, "GET", null, env), p).toEqual({ action: "deny", reason: "relaxed_mode_without_gate" });
      expect(await decideGate("/api/healthz", "GET", null, env)).toEqual({ action: "allow" });
      expect(await decideGate("/", "GET", null, { ...env, WOS_ALLOW_PUBLIC_RELAXED_MODE: "yes", APP_ORIGIN: "http://localhost:3100" })).toEqual({ action: "allow" });   // local test run only
      for (const origin of [undefined, "", "not a url", "https://app.nodwright.com", "https://staging.example.test", "http://localhost.evil.example", "https://127.0.0.1.nip.io"]) expect(await decideGate("/", "GET", null, { ...env, WOS_ALLOW_PUBLIC_RELAXED_MODE: "yes", APP_ORIGIN: origin }), String(origin)).toEqual({ action: "deny", reason: "relaxed_mode_without_gate" });   // production cannot inherit the test override
      expect(await decideGate("/", "GET", null, { ...env, WOS_ALLOW_PUBLIC_RELAXED_MODE: "true" })).toEqual({ action: "deny", reason: "relaxed_mode_without_gate" });
    }
  });
});

describe("middleware (the real function, every request class)", () => {
  afterEach(() => vi.unstubAllEnvs());
  const call = (path: string, init: { method?: string; authorization?: string } = {}) =>
    middleware(new NextRequest(`https://staging.example.test${path}`, { method: init.method ?? "GET", headers: init.authorization ? { authorization: init.authorization } : {} }));
  const stub = (env: Record<string, string>) => { for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v); };

  it("gated: 401 with a Basic challenge for pages, APIs, static files and images; 200-class pass-through with the right credentials", async () => {
    stub({ NODE_ENV: "production", WOS_STAGING_GATE: "on", WOS_STAGING_GATE_PASSWORD: PASSWORD, WOS_MOCK_MODE: "1" });
    for (const p of PATHS) {
      const denied = await call(p);
      expect(denied.status, p).toBe(401);
      expect(denied.headers.get("www-authenticate")).toMatch(/^Basic realm=/); expect(denied.headers.get("cache-control")).toBe("no-store");
      expect(await denied.text()).not.toContain(PASSWORD);
      const ok = await call(p, { authorization: basic("staging", PASSWORD) });
      expect(ok.status, p).toBe(200);
      // the CSP behavior is unchanged: HTML routes get a nonce policy, API/static do not
      expect(Boolean(ok.headers.get("content-security-policy")), p).toBe(needsCsp(p));
    }
    expect((await call("/api/healthz")).status).toBe(200);
    expect((await call("/api/trpc/x", { method: "POST" })).status).toBe(401);
  });
  it("misconfigured gate and relaxed-without-gate answer 503 to everything but the health check", async () => {
    stub({ NODE_ENV: "production", WOS_STAGING_GATE: "on", WOS_MOCK_MODE: "1" });
    for (const p of PATHS) { const r = await call(p, { authorization: basic("staging", PASSWORD) }); expect(r.status, p).toBe(503); expect(await r.text()).not.toContain(PASSWORD); }
    expect((await call("/api/healthz")).status).toBe(200);
    vi.unstubAllEnvs(); stub({ NODE_ENV: "production", WOS_MOCK_MODE: "1" });
    for (const p of PATHS) expect((await call(p)).status, p).toBe(503);
    expect((await call("/api/healthz")).status).toBe(200);
  });
  it("gate off in a normal deployment: pass-through, same CSP exclusions as before", async () => {
    stub({ NODE_ENV: "production", WOS_MOCK_MODE: "", WOS_REQUIRE_EMAIL_VERIFICATION: "", WOS_STAGING_GATE: "" });   // the vitest setup itself exports WOS_MOCK_MODE=1
    for (const p of PATHS) { const r = await call(p); expect(r.status, p).toBe(200); expect(Boolean(r.headers.get("content-security-policy")), p).toBe(needsCsp(p)); }
  });
  it("needsCsp keeps the previous matcher's exclusions", () => {
    const OLD = new RegExp("^/((?!api|_next/static|_next/image|brand|icons|.*\\.(?:png|svg|ico|webmanifest|txt|xml|json)).*)$");
    for (const p of [...PATHS, "/apiary", "/a.png/b", "/orgs/x/y.json", "/icons/x", "/_next/data/x.json", "/_next/webpack-hmr", "/healthz"]) expect(needsCsp(p), p).toBe(OLD.test(p));
  });
});

describe("WOS_DEPLOY_ENV=staging makes the gate mandatory", () => {
  const staging = { NODE_ENV: "production", WOS_DEPLOY_ENV: "staging" };
  it("refuses everything but the health check when the gate is not switched on", async () => {
    for (const p of ["/", "/api/auth/sign-up/email", "/api/trpc/x"]) expect(await decideGate(p, "GET", null, staging)).toEqual({ action: "deny", reason: "gate_misconfigured" });
    expect(await decideGate("/api/healthz", "GET", null, staging)).toEqual({ action: "allow" });
  });
  it("refuses when the gate is on but the password is missing or short", async () => {
    expect(await decideGate("/", "GET", null, { ...staging, WOS_STAGING_GATE: "on" })).toEqual({ action: "deny", reason: "gate_misconfigured" });
    expect(await decideGate("/", "GET", null, { ...staging, WOS_STAGING_GATE: "on", WOS_STAGING_GATE_PASSWORD: "short" })).toEqual({ action: "deny", reason: "gate_misconfigured" });
  });
  it("challenges, then admits correct credentials", async () => {
    const env = { ...staging, WOS_STAGING_GATE: "on", WOS_STAGING_GATE_PASSWORD: "correct-horse-battery-staple" };
    expect(await decideGate("/", "GET", null, env)).toEqual({ action: "challenge" });
    expect(await decideGate("/", "GET", "Basic " + btoa("staging:wrong-wrong-wrong-wrong"), env)).toEqual({ action: "challenge" });
    expect(await decideGate("/", "GET", "Basic " + btoa("staging:correct-horse-battery-staple"), env)).toEqual({ action: "allow" });
  });
  it("is inert for a normal deployment (no WOS_DEPLOY_ENV)", async () => {
    expect(await decideGate("/", "GET", null, { NODE_ENV: "production" })).toEqual({ action: "allow" });
  });
});

describe("staging web boundary (mock mode off for verification email)", () => {
  const ok = { NODE_ENV: "production", WOS_DEPLOY_ENV: "staging", WOS_STAGING_GATE: "on", WOS_STAGING_GATE_PASSWORD: "correct-horse-battery-staple", WOS_MOCK_MODE: "0" };
  const auth = "Basic " + btoa("staging:correct-horse-battery-staple");
  it("allows the approved shape: SMTP plus a recipient allow-list", async () => {
    expect(await decideGate("/", "GET", auth, { ...ok, SMTP_URL: "smtp://u:p@h:587", WOS_MAIL_ALLOWED_RECIPIENTS: "owner@example.com" })).toEqual({ action: "allow" });
  });
  it("refuses everything but the health check when SMTP has no allow-list, even with correct credentials", async () => {
    expect(await decideGate("/", "GET", auth, { ...ok, SMTP_URL: "smtp://u:p@h:587" })).toEqual({ action: "deny", reason: "staging_boundary_violation" });
    expect(await decideGate("/", "GET", auth, { ...ok, SMTP_URL: "smtp://u:p@h:587", WOS_MAIL_ALLOWED_RECIPIENTS: " , " })).toEqual({ action: "deny", reason: "staging_boundary_violation" });
    expect(await decideGate("/api/healthz", "GET", null, { ...ok, SMTP_URL: "smtp://u:p@h:587" })).toEqual({ action: "allow" });
  });
  it.each(["STRIPE_SECRET_KEY", "TWILIO_AUTH_TOKEN", "ANTHROPIC_API_KEY", "GOOGLE_CLIENT_SECRET", "POSTMARK_SERVER_TOKEN", "DATABASE_URL_ADMIN", "SAM_GOV_API_KEY", "WOS_PERMITS_FEED_URL"])("refuses when %s is present", async (k) => {
    expect(await decideGate("/", "GET", auth, { ...ok, WOS_MAIL_ALLOWED_RECIPIENTS: "owner@example.com", [k]: "x" })).toEqual({ action: "deny", reason: "staging_boundary_violation" });
  });
});
