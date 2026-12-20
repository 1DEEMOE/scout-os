import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "@playwright/test";

/**
 * Laboratory measurements in a real Chrome against `next start` on this computer, one benchmark database per run (wos_perf_<N>).
 * Cold = a new browser context (empty HTTP cache, signed in). Warm = a second navigation to the same URL in that context.
 * Client = a click that navigates inside the app. No network or CPU throttling. These are NOT field (real-user) measurements.
 * Env: BENCH_BASE (http://localhost:3101), BENCH_N (100|1000|10000|50000), RUNS (default 5), OUT (json path).
 */
const base = process.env.BENCH_BASE ?? "http://localhost:3101";
const N = Number(process.env.BENCH_N); const RUNS = Number(process.env.RUNS ?? 5);
const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, "../e2e/.seed.json"), "utf8"));
// The benchmark database keeps the workspace ids it was seeded with, which can differ from the current e2e seed file: ask the database.
const org = execFileSync("psql", [`postgres://postgres@127.0.0.1:5432/${`wos_perf_${N}`}`, "-X", "-tA", "-c", "SELECT tenant_id FROM discovered_entities GROUP BY 1 ORDER BY count(*) DESC LIMIT 1"]).toString().trim(); const dbUrl = `postgres://postgres@127.0.0.1:5432/wos_perf_${N}`;
const q = (sql) => execFileSync("psql", [dbUrl, "-X", "-tA", "-c", sql]).toString().trim();
if (q("SELECT shobj_description((SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database')") !== "nodwright-disposable-perf:v1") throw new Error("not a benchmark database");
const researched = q(`SELECT e.id FROM discovered_entities e JOIN discovery_research_tasks t ON t.entity_id = e.id AND t.status = 'done' WHERE e.tenant_id = '${org}' AND e.provider_entity_id LIKE 'perf-%' ORDER BY e.name LIMIT 1`);
const plain = q(`SELECT e.id FROM discovered_entities e WHERE e.tenant_id = '${org}' AND e.provider_entity_id LIKE 'perf-%' AND NOT EXISTS (SELECT 1 FROM discovery_research_tasks t WHERE t.entity_id = e.id) ORDER BY e.name LIMIT 1`);
const other = q("SELECT id FROM organizations WHERE id <> '" + org + "' ORDER BY id LIMIT 1");
const ORG = `/orgs/${org}`;
const PAGES = [
  ["Command Center", ORG], ["Engine overview", `${ORG}/scout`], ["Radar list", `${ORG}/scout/radar`], ["Opportunity record (not researched)", `${ORG}/scout/radar?selected=${plain}`],
  ["Research presentation (researched)", `${ORG}/scout/radar?selected=${researched}`], ["Radar search (server-side)", `${ORG}/scout/radar?q=${encodeURIComponent("Business 0000")}`], ["Autopilot", `${ORG}/scout/autopilot`],
  ["Revenue Intelligence (all history)", `${ORG}/scout/results`], ["Revenue Intelligence (month)", `${ORG}/scout/results?period=month`], ["Revenue Intelligence (year to date)", `${ORG}/scout/results?period=ytd`],
  ["Prospect opportunities list", `${ORG}/opportunities`], ["Workspace list", "/orgs"],
];
const PHONE = new Set(["Command Center", "Radar list", "Opportunity record (not researched)", "Revenue Intelligence (all history)"]);
const stat = (a) => { const s = [...a].sort((x, y) => x - y); return { median: +s[Math.floor(s.length / 2)].toFixed(1), min: +s[0].toFixed(1), max: +s[s.length - 1].toFixed(1), runs: a.length }; };
const INIT = `window.__m={lcp:0,cls:0};new PerformanceObserver(l=>{for(const e of l.getEntries())window.__m.lcp=e.startTime}).observe({type:'largest-contentful-paint',buffered:true});new PerformanceObserver(l=>{for(const e of l.getEntries())if(!e.hadRecentInput)window.__m.cls+=e.value}).observe({type:'layout-shift',buffered:true});`;
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const version = browser.version();

async function signedState() {
  const c = await browser.newContext(); const p = await c.newPage();
  for (let a = 0; a < 5; a++) { await p.goto(`${base}/sign-in`); await p.getByLabel("Email").fill("owner@e2e.test"); await p.getByLabel("Password").fill(seed.password); await p.getByRole("button", { name: "Sign in" }).click(); try { await p.waitForURL(/\/orgs$/, { timeout: 8000 }); break; } catch { await p.waitForTimeout(11000); } }
  const s = await c.storageState(); await c.close(); return s;
}
async function metrics(p) {
  await p.waitForTimeout(1200);
  return p.evaluate(() => {
    const n = performance.getEntriesByType("navigation")[0]; const r = performance.getEntriesByType("resource");
    const sum = (f) => r.filter(f).reduce((t, e) => t + (e.transferSize || 0), 0);
    return { ttfb: n.responseStart, fcp: (performance.getEntriesByName("first-contentful-paint")[0] || { startTime: 0 }).startTime, lcp: window.__m.lcp, cls: window.__m.cls, load: n.loadEventEnd, htmlKB: (n.transferSize || 0) / 1024, jsKB: sum((e) => e.initiatorType === "script" || /\.js(\?|$)/.test(e.name)) / 1024, requests: r.length, nodes: document.getElementsByTagName("*").length, heapMB: (performance.memory?.usedJSHeapSize || 0) / 1048576 };
  });
}
const collect = (rows) => Object.fromEntries(Object.keys(rows[0]).map((k) => [k, stat(rows.map((r) => r[k]))]));
const state = await signedState();
const out = { environment: { commit: execFileSync("git", ["rev-parse", "--short", "HEAD"]).toString().trim(), workingTreeClean: execFileSync("git", ["status", "--porcelain", "--", "../../packages", "src", "perf"]).toString().trim() === "", chrome: version, node: process.version, os: `${os.type()} ${os.release()}`, cpu: os.cpus()[0].model, vCPUs: os.cpus().length, memoryGB: +(os.totalmem() / 2 ** 30).toFixed(1), database: `wos_perf_${N}`, server: "next start (production build), mock mode, local PostgreSQL 16, same machine", role: "workspace owner (owner@e2e.test)", network: "loopback, no throttling", cpuThrottle: "none", runsPerCondition: RUNS, measuredAt: new Date().toISOString(), kind: "laboratory (not field data)" }, pages: [], interactions: [] };
for (const [name, p] of PAGES) {
  for (const vp of [{ label: "desktop 1280x800", width: 1280, height: 800 }, ...(PHONE.has(name) ? [{ label: "phone 390x844", width: 390, height: 844 }] : [])]) {
    const cold = [], warm = []; let status = 0;
    for (let i = 0; i < RUNS; i++) {
      const ctx = await browser.newContext({ storageState: state, viewport: { width: vp.width, height: vp.height } }); await ctx.addInitScript(INIT); const page = await ctx.newPage();
      const resp = await page.goto(base + p, { waitUntil: "load" }); status = resp?.status() ?? 0; cold.push(await metrics(page));
      await page.goto(base + p, { waitUntil: "load" }); warm.push(await metrics(page)); await ctx.close();
    }
    out.pages.push({ name, path: p.replace(org, ":org").replace(researched, ":researched").replace(plain, ":plain"), viewport: vp.label, httpStatus: status, cold: collect(cold), warm: collect(warm) });
    console.error(`${N} ${name} [${vp.label}] cold LCP median ${out.pages.at(-1).cold.lcp.median} ms`);
  }
}
// client-side navigations and one in-page interaction (lab diagnostics, not INP)
async function timed(label, setup, act, done) {
  const ms = [];
  try {
  for (let i = 0; i < RUNS; i++) {
    const ctx = await browser.newContext({ storageState: state, viewport: { width: 1280, height: 800 } }); const page = await ctx.newPage(); await setup(page);
    const t = Date.now(); await act(page); await done(page); await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))); ms.push(Date.now() - t); await ctx.close();
  }
  out.interactions.push({ label, ...stat(ms), unit: "ms from click to next painted frame (wall clock, includes server render)" });
  } catch (e) { out.interactions.push({ label, error: String(e.message).split("\n")[0], completedRuns: ms.length }); }
}
await timed("Client navigation: Command Center to Results", async (p) => { await p.goto(base + ORG, { waitUntil: "load" }); }, (p) => p.locator('a[href$="/scout/results"]:visible').first().click(), (p) => p.waitForURL(/\/scout\/results/));
await timed("Radar: open a business from the list", async (p) => { await p.goto(`${base}${ORG}/scout/radar`, { waitUntil: "load" }); }, (p) => p.locator('a[href*="selected="]:visible').first().click(), (p) => p.waitForURL(/selected=/));
await timed("Revenue Intelligence: change the reporting period", async (p) => { await p.goto(`${base}${ORG}/scout/results`, { waitUntil: "load" }); }, (p) => p.getByRole("link", { name: "This month" }).click(), (p) => p.waitForURL(/period=month/));
await timed("Workspace switch: open another workspace from the list", async (p) => { await p.goto(`${base}/orgs`, { waitUntil: "load" }); }, (p) => p.locator(`a[href^="/orgs/${other}"]`).first().click(), (p) => p.waitForURL(new RegExp(`/orgs/${other}`)));
await browser.close();
mkdirSync(path.dirname(process.env.OUT), { recursive: true }); writeFileSync(process.env.OUT, JSON.stringify(out, null, 1));
