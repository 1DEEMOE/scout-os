import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { middleware } from "../src/middleware";
import { needsCsp } from "../src/server/csp";
import { GateThrottle, clientKeyFrom, decideGate, gatePasswordStrong, gateRequest, MIN_GATE_PASSWORD, stagingBoundaryViolations } from "../src/server/staging-gate";
import { FORBIDDEN_IN_STAGING } from "../src/server/worker-boundary";
import { STAGING_FORBIDDEN_COMMON, parseAllowList } from "../src/server/staging-forbidden";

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
    middleware(new NextRequest(`https://staging.example.test${path}`, { method: init.method ?? "GET", headers: { "x-forwarded-proto": "https", ...(init.authorization ? { authorization: init.authorization } : {}) } }));
  const stub = (env: Record<string, string>) => { for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v); };

  it("gated: 401 with a Basic challenge for pages, APIs, static files and images; 200-class pass-through with the right credentials", async () => {
    stub({ NODE_ENV: "production", WOS_STAGING_GATE: "on", WOS_STAGING_GATE_PASSWORD: PASSWORD, WOS_MOCK_MODE: "1" });
    for (const p of PATHS) {
      const denied = await call(p);
      expect(denied.status, p).toBe(401);
      expect(denied.headers.get("www-authenticate")).toMatch(/^Basic realm=/); expect(denied.headers.get("cache-control")).toMatch(/no-store/);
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
    const env = { ...staging, APP_ORIGIN: "https://nodwright-web.onrender.com", WOS_STAGING_GATE: "on", WOS_STAGING_GATE_PASSWORD: "correct-horse-battery-staple" };
    expect(await decideGate("/", "GET", null, env)).toEqual({ action: "challenge" });
    expect(await decideGate("/", "GET", "Basic " + btoa("staging:wrong-wrong-wrong-wrong"), env)).toEqual({ action: "challenge" });
    expect(await decideGate("/", "GET", "Basic " + btoa("staging:correct-horse-battery-staple"), env)).toEqual({ action: "allow" });
  });
  it("is inert for a normal deployment (no WOS_DEPLOY_ENV)", async () => {
    expect(await decideGate("/", "GET", null, { NODE_ENV: "production" })).toEqual({ action: "allow" });
  });
});

describe("staging web boundary (mock mode off for verification email)", () => {
  const ok = { NODE_ENV: "production", WOS_DEPLOY_ENV: "staging", WOS_STAGING_GATE: "on", WOS_STAGING_GATE_PASSWORD: "correct-horse-battery-staple", WOS_MOCK_MODE: "0", APP_ORIGIN: "https://nodwright-web.onrender.com" };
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


describe("review P0: private access protection", () => {
  const env = { NODE_ENV: "production", WOS_DEPLOY_ENV: "staging", WOS_STAGING_GATE: "on", WOS_STAGING_GATE_PASSWORD: "correct-horse-battery-staple", WOS_MOCK_MODE: "0", APP_ORIGIN: "https://nodwright-web.onrender.com" };
  const good = "Basic " + btoa("staging:correct-horse-battery-staple");
  const bad = (n: number) => "Basic " + btoa(`staging:wrong-guess-number-${n}-xxxxxxxx`);
  const ctx = (now: number, key = "203.0.113.7", proto: string | null = "https") => ({ clientKey: key, forwardedProto: proto, now });

  it("requires a high-entropy password: 20+ characters with 12+ distinct", () => {
    expect(MIN_GATE_PASSWORD).toBe(20);
    for (const weak of ["", "short", "a".repeat(40), "abababababababababababab", "1234567890123456", "passwordpassword"]) expect(gatePasswordStrong(weak), weak).toBe(false);
    expect(gatePasswordStrong("correct-horse-battery-staple")).toBe(true);
    expect(gatePasswordStrong("q7Zr!m2Xk9-LwT4vB8nP3c")).toBe(true);
  });
  it("a gate with a weak password (even 19 or repeated characters) refuses everything but the health check", async () => {
    for (const pw of ["x".repeat(30), "aAbBcCdD1234567890"]) {
      expect(await decideGate("/", "GET", "Basic " + btoa(`staging:${pw}`), { ...env, WOS_STAGING_GATE_PASSWORD: pw })).toEqual({ action: "deny", reason: "gate_misconfigured" });
      expect(await decideGate("/api/healthz", "GET", null, { ...env, WOS_STAGING_GATE_PASSWORD: pw })).toEqual({ action: "allow" });
    }
  });
  it("locks a client out for 15 minutes after 5 wrong credentials, even for the correct password; a missing header is not a failure", async () => {
    const t = new GateThrottle(); const t0 = 1_000_000;
    for (let i = 0; i < 20; i++) expect(await gateRequest("/", "GET", null, env, ctx(t0 + i), t)).toEqual({ action: "challenge" });   // browser first requests never lock
    for (let i = 0; i < 5; i++) expect(await gateRequest("/", "GET", bad(i), env, ctx(t0 + 100 + i), t)).toEqual({ action: "challenge" });
    expect(await gateRequest("/", "GET", good, env, ctx(t0 + 200), t)).toMatchObject({ action: "limited" });     // locked: the right password is refused too
    expect(await gateRequest("/", "POST", bad(9), env, ctx(t0 + 300), t)).toMatchObject({ action: "limited" });
    const r = await gateRequest("/api/trpc/x", "GET", good, env, ctx(t0 + 400), t);
    expect(r).toMatchObject({ action: "limited" }); expect((r as { retryAfter: number }).retryAfter).toBeGreaterThan(800);
    expect(await gateRequest("/", "GET", good, env, ctx(t0 + 200, "198.51.100.9"), t)).toEqual({ action: "allow" });   // another client is unaffected
    expect(await gateRequest("/api/healthz", "GET", null, env, ctx(t0 + 500), t)).toEqual({ action: "allow" });   // the health check is never throttled
    expect(await gateRequest("/", "GET", good, env, ctx(t0 + 15 * 60_000 + 200), t)).toEqual({ action: "allow" });   // lock expires
  });
  it("a successful sign-in before the limit resets nothing it should not; failures spread over more than 15 minutes do not accumulate", async () => {
    const t = new GateThrottle(); const t0 = 5_000_000;
    for (let i = 0; i < 4; i++) await gateRequest("/", "GET", bad(i), env, ctx(t0 + i * 6 * 60_000), t);   // one failure every 6 minutes: never 5 inside a 15-minute window
    expect(await gateRequest("/", "GET", good, env, ctx(t0 + 25 * 60_000), t)).toEqual({ action: "allow" });
  });
  it("100 wrong credentials from rotating addresses lock every client (address rotation does not bypass it)", async () => {
    const t = new GateThrottle(); const t0 = 9_000_000;
    for (let i = 0; i < 100; i++) await gateRequest("/", "GET", bad(i), env, ctx(t0 + i, `192.0.2.${i}`), t);
    expect(await gateRequest("/", "GET", good, env, ctx(t0 + 1000, "198.51.100.200"), t)).toMatchObject({ action: "limited" });
  });
  it("requires HTTPS: a request that did not arrive over TLS (no or http x-forwarded-proto) is refused before credentials are examined", async () => {
    const t = new GateThrottle();
    for (const proto of [null, "http", ""]) expect(await gateRequest("/", "GET", good, env, ctx(1, "k", proto), t), String(proto)).toEqual({ action: "deny", reason: "tls_required" });
    expect(await gateRequest("/", "GET", good, env, ctx(1, "k", "HTTPS"), t)).toEqual({ action: "allow" });
    expect(await gateRequest("/api/healthz", "GET", null, env, ctx(1, "k", null), t)).toEqual({ action: "allow" });   // Render's own health probe is plain HTTP inside the platform
  });
  it("the boundary refuses a non-https APP_ORIGIN or BETTER_AUTH_URL, a missing APP_ORIGIN, and the relaxed-mode override", async () => {
    expect(stagingBoundaryViolations(env)).toEqual([]);
    expect(stagingBoundaryViolations({ ...env, APP_ORIGIN: "http://nodwright-web.onrender.com" })).toHaveLength(1);
    expect(stagingBoundaryViolations({ ...env, BETTER_AUTH_URL: "http://nodwright-web.onrender.com" })).toHaveLength(1);
    expect(stagingBoundaryViolations({ ...env, APP_ORIGIN: undefined })).toHaveLength(1);
    expect(stagingBoundaryViolations({ ...env, WOS_ALLOW_PUBLIC_RELAXED_MODE: "yes" })).toHaveLength(1);
  });
  it("clientKeyFrom honours the trusted proxy hop count and cannot be steered by a spoofed leading entry", () => {
    expect(clientKeyFrom("203.0.113.7", 1)).toBe("203.0.113.7");
    expect(clientKeyFrom("6.6.6.6, 203.0.113.7", 1)).toBe("203.0.113.7");        // client-supplied entry first, Render's appended address last
    expect(clientKeyFrom("6.6.6.6, 203.0.113.7, 10.0.0.1", 2)).toBe("203.0.113.7");
    expect(clientKeyFrom(null, 1)).toBe("unknown");
  });
  it("WOS_DEPLOY_ENV matches regardless of case or padding, so a typo cannot silently drop the gate", async () => {
    for (const v of ["Staging", " staging ", "STAGING"]) expect(await decideGate("/", "GET", null, { NODE_ENV: "production", WOS_DEPLOY_ENV: v })).toEqual({ action: "deny", reason: "gate_misconfigured" });
  });
});

describe("review P0: staging responses carry private headers on every outcome", () => {
  afterEach(() => { vi.unstubAllEnvs(); });
  const stage = (extra: Record<string, string> = {}) => {
    for (const k of [...STAGING_FORBIDDEN_COMMON, "SMTP_URL", "WOS_MAIL_ALLOWED_RECIPIENTS", "WOS_ALLOW_PUBLIC_RELAXED_MODE"]) vi.stubEnv(k, "");   // the test runner's own environment may carry a database admin URL
    vi.stubEnv("BETTER_AUTH_URL", "https://nodwright-web.onrender.com");
    for (const [k, v] of Object.entries({ NODE_ENV: "production", WOS_DEPLOY_ENV: "staging", WOS_STAGING_GATE: "on", WOS_STAGING_GATE_PASSWORD: "correct-horse-battery-staple", WOS_MOCK_MODE: "0", APP_ORIGIN: "https://nodwright-web.onrender.com", ...extra })) vi.stubEnv(k, v);
  };
  const req = (path: string, h: Record<string, string> = {}) => new NextRequest(`http://localhost:3000${path}`, { headers: { "x-forwarded-proto": "https", "x-forwarded-for": "203.0.113.50", ...h } });
  const expectPrivate = (r: Response) => {
    expect(r.headers.get("x-robots-tag")).toBe("noindex, nofollow, noarchive");
    expect(r.headers.get("cache-control")).toMatch(/no-store/);
    expect(r.headers.get("strict-transport-security")).toMatch(/max-age=\d+/);
    expect(r.headers.get("referrer-policy")).toBe("no-referrer");
  };
  it("401 challenge, 200 pass-through, health, 503 misconfiguration and 403 non-TLS all carry noindex, no-store, HSTS", async () => {
    stage();
    const r401 = await middleware(req("/")); expect(r401.status).toBe(401); expectPrivate(r401);
    const ok = await middleware(req("/", { authorization: "Basic " + btoa("staging:correct-horse-battery-staple") })); expect(ok.status).toBe(200); expectPrivate(ok);
    const health = await middleware(req("/api/healthz")); expect(health.status).toBe(200); expectPrivate(health);
    const tls = await middleware(req("/", { "x-forwarded-proto": "http" })); expect(tls.status).toBe(403); expectPrivate(tls);
    stage({ STRIPE_SECRET_KEY: "x" });
    const v = await middleware(req("/", { authorization: "Basic " + btoa("staging:correct-horse-battery-staple") })); expect(v.status).toBe(503); expectPrivate(v);
  });
  it("the 6th wrong attempt from one address answers 429 with Retry-After and the private headers", async () => {
    stage();
    const h = (n: number) => ({ authorization: "Basic " + btoa(`staging:nope-nope-nope-nope-${n}`), "x-forwarded-for": "203.0.113.99" });
    for (let i = 0; i < 5; i++) expect((await middleware(req("/", h(i)))).status).toBe(401);
    const r = await middleware(req("/", { ...h(6), authorization: "Basic " + btoa("staging:correct-horse-battery-staple") }));
    expect(r.status).toBe(429); expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0); expectPrivate(r);
  });
  it("a deployment that is not private (no gate, no staging env) gets none of these headers", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const r = await middleware(new NextRequest("http://localhost:3000/"));
    expect(r.headers.get("x-robots-tag")).toBeNull(); expect(r.headers.get("strict-transport-security")).toBeNull();
  });
});

describe("review P0: the web and worker forbidden lists cannot drift", () => {
  it("the worker list is the shared list plus SMTP_URL; SAM_GOV_API_KEY is in both", () => {
    expect([...FORBIDDEN_IN_STAGING].sort()).toEqual([...STAGING_FORBIDDEN_COMMON, "SMTP_URL"].sort());
    expect(STAGING_FORBIDDEN_COMMON).toContain("SAM_GOV_API_KEY");
    expect(FORBIDDEN_IN_STAGING).toContain("SAM_GOV_API_KEY");
  });
  it("allow-list syntax: single mailboxes only", () => {
    expect(parseAllowList("a@x.com, B@Y.org")).toEqual({ list: ["a@x.com", "b@y.org"], invalid: [] });
    expect(parseAllowList("")).toEqual({ list: [], invalid: [] });
    for (const bad of ["@x.com", "*@x.com", "x.com", "a@x", "Name <a@x.com>", "a@x.com;b@x.com", "a@x.com b@x.com", "\"a b\"@x.com", "a@x.com,", ",a@x.com", "a@@x.com", "a@x.com\nb@x.com"]) expect(parseAllowList(bad).invalid.length, bad).toBeGreaterThan(0);
    expect(parseAllowList(Array.from({ length: 11 }, (_, i) => `u${i}@x.com`).join(",")).invalid.length).toBeGreaterThan(0);
  });
  it("the boundary refuses an invalid allow-list entry even without SMTP", () => {
    const e = { WOS_DEPLOY_ENV: "staging", APP_ORIGIN: "https://x.onrender.com", WOS_MAIL_ALLOWED_RECIPIENTS: "*@example.com" };
    expect(stagingBoundaryViolations(e).join()).toContain("single email addresses");
    expect(stagingBoundaryViolations({ ...e, SMTP_URL: "smtp://u:p@h:587", WOS_MAIL_ALLOWED_RECIPIENTS: "owner@example.com, Name <x@y.com>" }).join()).toContain("single email addresses");
  });
});
