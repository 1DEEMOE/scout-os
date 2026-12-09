#!/usr/bin/env node
// Nodwright staging smoke test. Works against a LOCAL staging-like server or the hosted private preview.
// It only drives the app's own sign-up / workspace screens and then reads pages. It sends nothing to customers.
//
// Run from apps/web (so Playwright resolves):  node ../../scripts/staging-smoke.mjs
// Environment (never put real secrets in files you commit):
//   BASE_URL           e.g. http://localhost:3200  or  https://nodwright-web.onrender.com
//   GATE_USER / GATE_PASSWORD   the HTTP Basic staging gate login (omit when the gate is off)
//   ACCOUNT_EMAIL / ACCOUNT_PASSWORD   the account to use
//   MODE               "signup" (default: create the account + a workspace) or "signin" (existing account; uses ORG_ID)
//   ORG_ID             workspace id for MODE=signin
//   OUT                output folder (default ./smoke-out)
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
// Resolve Playwright from the folder you run this in (apps/web), not from this script's folder.
const { chromium } = createRequire(path.join(process.cwd(), "package.json"))("@playwright/test");

const BASE = (process.env.BASE_URL ?? "").replace(/\/$/, "");
if (!BASE) { console.error("BASE_URL is required"); process.exit(2); }
const GATE = process.env.GATE_PASSWORD ? { username: process.env.GATE_USER ?? "owner", password: process.env.GATE_PASSWORD } : undefined;
const EMAIL = process.env.ACCOUNT_EMAIL, PASSWORD = process.env.ACCOUNT_PASSWORD;
if (!EMAIL || !PASSWORD) { console.error("ACCOUNT_EMAIL and ACCOUNT_PASSWORD are required"); process.exit(2); }
const MODE = process.env.MODE ?? "signup";
const OUT = path.resolve(process.env.OUT ?? "smoke-out");
mkdirSync(OUT, { recursive: true });

const results = []; // { area, check, ok, detail }
const rec = (area, check, ok, detail = "") => { results.push({ area, check, ok, detail }); console.log(`${ok ? "PASS" : "FAIL"}  ${area}: ${check}${detail ? "  (" + detail + ")" : ""}`); };

// 1. Unauthenticated requests are rejected (only meaningful when the gate is on).
if (GATE) {
  for (const p of ["/", "/sign-in", "/api/trpc/org.listMine", "/_next/static/chunks/none.js"]) {
    const r = await fetch(BASE + p, { redirect: "manual" });
    rec("gate", `no credentials -> ${p}`, r.status === 401, `status ${r.status}`);
  }
  const bad = await fetch(BASE + "/", { headers: { authorization: "Basic " + Buffer.from("owner:wrong-password-guess").toString("base64") } });
  rec("gate", "wrong password rejected", bad.status === 401, `status ${bad.status}`);
}
const hz = await fetch(BASE + "/api/healthz");
rec("health", "/api/healthz is open and answers 200", hz.status === 200, `status ${hz.status}`);

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ["--no-sandbox"] });
const mk = (w, h, scheme) => browser.newContext({ viewport: { width: w, height: h }, colorScheme: scheme, httpCredentials: GATE });
let ctx = await mk(1280, 900, "light");
const page = await ctx.newPage();
const consoleErrors = [];
page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text().slice(0, 200)); });
const requestsOut = new Set();
page.on("request", (rq) => { const u = new URL(rq.url()); if (u.origin !== new URL(BASE).origin && !/^(data|blob):/.test(rq.url())) requestsOut.add(u.origin); });

let orgId = process.env.ORG_ID ?? "";
if (MODE === "signup") {
  await page.goto(BASE + "/sign-up", { waitUntil: "networkidle" });
  const nameInput = page.locator('input[name="name"]');
  if (await nameInput.count()) await nameInput.fill("Owner Preview");
  await page.locator('input[name="email"]').fill(EMAIL);
  await page.locator('input[name="password"]').fill(PASSWORD);
  await page.locator("form button").first().click();
  await page.waitForURL((u) => !u.pathname.startsWith("/sign-up"), { timeout: 20000 }).catch(() => {});
  rec("auth", "account creation signs in", !page.url().includes("/sign-up") && !page.url().includes("/sign-in"), new URL(page.url()).pathname);
  await page.goto(BASE + "/orgs", { waitUntil: "networkidle" });
  if (!/\/orgs\/[0-9a-f-]{36}/.test(page.url())) {
    await page.locator('input[name="name"]').fill("Preview Workspace (staging)");
    await page.getByRole("button", { name: /^Create/ }).click();
    await page.waitForURL(/\/orgs\/[0-9a-f-]{36}/, { timeout: 20000 }).catch(() => {});
  }
  const m = page.url().match(/\/orgs\/([0-9a-f-]{36})/);
  orgId = m ? m[1] : "";
  rec("workspace", "workspace created", !!orgId, orgId ? "created" : "no org id in URL " + new URL(page.url()).pathname);
} else {
  await page.goto(BASE + "/sign-in", { waitUntil: "networkidle" });
  await page.locator('input[name="email"]').fill(EMAIL);
  await page.locator('input[name="password"]').fill(PASSWORD);
  await page.locator("form button").first().click();
  await page.waitForURL((u) => !u.pathname.startsWith("/sign-in"), { timeout: 20000 }).catch(() => {});
  rec("auth", "owner sign-in", !page.url().includes("/sign-in"), new URL(page.url()).pathname);
}
if (!orgId) { writeFileSync(path.join(OUT, "results.json"), JSON.stringify(results, null, 1)); await browser.close(); process.exit(1); }

const ROUTES = [
  ["Command Center", ""], ["Approvals", "/approvals"], ["Tasks", "/tasks"], ["Chat", "/chat"], ["First run", "/first-run"], ["Welcome", "/welcome"],
  ["Acquisition onboarding", "/scout/onboarding"], ["Acquisition setup", "/scout/setup"], ["Acquisition start", "/scout/start"],
  ["Live Opportunity Engine", "/scout/intelligence"], ["Live Opportunity Engine: ICP", "/scout/intelligence/icp"], ["Opportunities", "/opportunities"],
  ["Opportunity Radar", "/scout/radar"], ["Radar: leads", "/scout/leads"], ["Radar: signals", "/scout/signals"], ["Radar: territory", "/scout/territory"],
  ["Business research (contacts)", "/scout/contacts"], ["Identity", "/scout/identity"],
  ["Acquisition Autopilot", "/scout/autopilot"], ["Results / Revenue Intelligence", "/scout/results"],
  ["Customers", "/sales"], ["New customer deal", "/sales/new"],
  ["Inbox", "/inbox"], ["Jobs", "/jobs"], ["New job", "/jobs/new"], ["Schedule / dispatch", "/dispatch"], ["Invoices", "/finance"], ["Reviews", "/reviews"],
  ["Settings", "/settings"], ["Settings: money", "/settings/money"], ["Settings: front desk", "/settings/front-desk"], ["Settings: notifications", "/settings/notifications"],
  ["Billing", "/billing"], ["Agents", "/agents"], ["Routines", "/routines"], ["Memory", "/memory"], ["Library", "/library"], ["Analytics", "/analytics"],
  ["Audit", "/audit"], ["Activity", "/activity"], ["Goals", "/goals"], ["Compliance", "/compliance"], ["Recovery", "/recovery"], ["Reports", "/reports/monthly"], ["Weather", "/weather"],
];
const BROKEN = /this page hit a problem|something went wrong|application error|internal server error|unhandled|does not exist|relation "|permission denied|digest:/i;
for (const [vpName, w, h, scheme] of [["desktop-light", 1440, 900, "light"], ["phone-dark", 390, 844, "dark"]]) {
  await ctx.close(); ctx = await mk(w, h, scheme);
  const p = await ctx.newPage();
  // carry the session: sign in again in this context
  await p.goto(BASE + "/sign-in", { waitUntil: "networkidle" });
  await p.locator('input[name="email"]').fill(EMAIL); await p.locator('input[name="password"]').fill(PASSWORD);
  await p.locator("form button").first().click(); await p.waitForURL((u) => !u.pathname.startsWith("/sign-in"), { timeout: 20000 }).catch(() => {});
  for (const [name, suffix] of ROUTES) {
    let status = 0, text, overflow = false, h1 = "";
    try {
      const r = await p.goto(`${BASE}/orgs/${orgId}${suffix}`, { waitUntil: "networkidle", timeout: 30000 });
      status = r?.status() ?? 0;
      text = (await p.locator("body").innerText()).slice(0, 4000);
      h1 = (await p.locator("h1").first().innerText().catch(() => "")).slice(0, 80);
      overflow = await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      if (vpName === "phone-dark" || ["", "/scout/autopilot", "/scout/results", "/jobs/new", "/sales"].includes(suffix)) await p.screenshot({ path: path.join(OUT, `${vpName}-${suffix.replace(/\W+/g, "_") || "home"}.png`), fullPage: true }).catch(() => {});
    } catch (e) { text = String(e).slice(0, 200); }
    text ??= ""; const broken = status >= 500 || status === 0 || BROKEN.test(text);
    const honest = /not enabled|isn.t available|not available|not connected|nothing here yet|no .* yet|turned off|not switched on|unavailable/i.test(text);
    const gated = status === 404 && /isn.t available to you/i.test(text); // a feature that is switched off answers with a clear message
    rec(`${vpName}`, `${name}`, (status === 200 || gated) && !broken && !overflow, `${gated ? "GATED OFF (feature flag), clear message; " : ""}status ${status}; "${h1}"; ${overflow ? "HORIZONTAL OVERFLOW; " : ""}${broken ? "BROKEN TEXT; " : ""}${honest ? "has an honest-state message" : ""}`);
  }
}
rec("external", "browser contacted no other origin", requestsOut.size === 0, [...requestsOut].join(", "));
rec("console", "no console errors on sign-up/workspace path", consoleErrors.length === 0, consoleErrors.slice(0, 3).join(" | "));
await browser.close();
const fails = results.filter((r) => !r.ok);
writeFileSync(path.join(OUT, "results.json"), JSON.stringify({ base: BASE, orgIdPresent: !!orgId, when: new Date().toISOString(), pass: results.length - fails.length, fail: fails.length, results }, null, 1));
console.log(`\n${results.length - fails.length} passed, ${fails.length} failed. Details: ${path.join(OUT, "results.json")}`);
process.exit(fails.length ? 1 : 0);
