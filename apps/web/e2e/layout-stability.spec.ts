import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { evidenceDir } from "./evidence-dir";

/**
 * G6 layout stability, repeated LABORATORY measurements (local production build, synthetic fixtures, one machine). Not field data.
 * Cumulative layout shift (CLS) from the Layout Instability API, shifts with recent input excluded, five fresh browser contexts per case.
 * Loads: cold page load. Interactions: CLS accumulated during 1.5 s after a client-side action (record selection, period change, workspace switch).
 */
const root = path.resolve(import.meta.dirname, "..");
const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { scoutOrgId: string; intelOrgId: string; emptyOrgId: string; password: string };
const env = { ...process.env, DATABASE_URL: process.env.E2E_DATABASE_URL ?? "postgres://app_user:app_dev_pw@localhost:5432/wos_e2e" };
const run = (file: string, ...args: string[]) => execFileSync("npx", ["tsx", `e2e/${file}`, ...args], { cwd: root, env, stdio: "pipe" });
const out = evidenceDir("layout-stability");
const RUNS = 5;
const sc = `/orgs/${seed.scoutOrgId}`;
const VPS = [{ name: "desktop", width: 1280, height: 800 }, { name: "phone", width: 390, height: 844 }];
const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]!;
const OBSERVER = () => {
  const w = window as unknown as { __cls: number; __shifts: string[] };
  w.__cls = 0; w.__shifts = [];
  new PerformanceObserver((l) => { for (const e of l.getEntries() as unknown as { value: number; hadRecentInput: boolean; sources?: { node?: Node }[] }[]) if (!e.hadRecentInput) { w.__cls += e.value; w.__shifts.push(`${e.value.toFixed(4)} ${(e.sources ?? []).map((s) => (s.node as Element | undefined)?.nodeName ?? "?").join(",")}`); } }).observe({ type: "layout-shift", buffered: true });
};
const read = (page: Page) => page.evaluate(() => { const w = window as unknown as { __cls: number; __shifts: string[] }; const v = { cls: w.__cls, shifts: w.__shifts.slice(0, 3) }; w.__cls = 0; w.__shifts = []; return v; });

const LOADS: [string, string][] = [["command-center", sc], ["command-center-empty-workspace", `/orgs/${seed.emptyOrgId}`], ["live-opportunity-engine", `${sc}/scout`], ["opportunity-list-leads", `${sc}/scout/leads`], ["radar", `${sc}/scout/radar`], ["autopilot", `${sc}/scout/autopilot`], ["revenue-intelligence", `${sc}/scout/results?period=all`]];

test.beforeAll(() => { run("radar-seed.ts"); run("finance-fixture.ts", "--cleanup"); run("finance-fixture.ts"); run("autopilot-fixture.ts", "--cleanup"); run("autopilot-fixture.ts"); mkdirSync(out, { recursive: true }); });
test.afterAll(() => { run("autopilot-fixture.ts", "--cleanup"); run("finance-fixture.ts", "--cleanup"); });

async function session(browser: Browser) {
  const ctx = await browser.newContext(); const page = await ctx.newPage();
  for (let attempt = 0; ; attempt++) {
    await page.goto("/sign-in"); await page.getByLabel("Email").fill("owner@e2e.test"); await page.getByLabel("Password").fill(seed.password); await page.getByRole("button", { name: "Sign in" }).click();
    try { await expect(page).toHaveURL(/\/orgs$/, { timeout: 5000 }); break; } catch (err) { if (attempt >= 5) throw err; await page.waitForTimeout(11_000); }
  }
  const state = await ctx.storageState(); await ctx.close(); return state;
}

test("repeated CLS: loads and client-side interactions", async ({ browser }) => {
  test.setTimeout(540_000);
  const state = await session(browser);
  const rows: Record<string, unknown>[] = [];
  const record = (kind: string, name: string, vp: string, vals: number[], shifts: string[]) => rows.push({ kind, name, viewport: vp, runs: vals.length, values: vals.map((v) => Math.round(v * 10000) / 10000), median: Math.round(median(vals) * 10000) / 10000, max: Math.round(Math.max(...vals) * 10000) / 10000, sampleShifts: shifts.slice(0, 3) });
  for (const vp of VPS) {
    for (const [name, url] of LOADS) {
      const vals: number[] = []; const sh: string[] = [];
      for (let k = 0; k < RUNS; k++) {
        const ctx = await browser.newContext({ storageState: state, viewport: { width: vp.width, height: vp.height } }); const page = await ctx.newPage();
        await page.addInitScript(OBSERVER); await page.goto(url, { waitUntil: "load" }); await page.waitForLoadState("networkidle"); await page.waitForTimeout(800);
        const r = await read(page); vals.push(r.cls); sh.push(...r.shifts); await ctx.close();
      }
      record("load", name, vp.name, vals, sh);
    }
    // interactions, in one warm session each run
    const inter: Record<string, { vals: number[]; sh: string[] }> = { "record-selection": { vals: [], sh: [] }, "reporting-period-change": { vals: [], sh: [] }, "workspace-switch": { vals: [], sh: [] } };
    for (let k = 0; k < RUNS; k++) {
      const ctx = await browser.newContext({ storageState: state, viewport: { width: vp.width, height: vp.height } }); const page = await ctx.newPage();
      await page.addInitScript(OBSERVER);
      await page.goto(`${sc}/scout/radar`, { waitUntil: "networkidle" }); await read(page);
      await page.getByRole("list", { name: "Businesses found" }).getByRole("link").first().click(); await page.getByRole("article").waitFor(); await page.waitForTimeout(1500);
      let r = await read(page); inter["record-selection"]!.vals.push(r.cls); inter["record-selection"]!.sh.push(...r.shifts);
      await page.goto(`${sc}/scout/results?period=all`, { waitUntil: "networkidle" }); await read(page);
      await page.getByRole("navigation", { name: "Reporting period" }).getByRole("link", { name: "Last 30 days" }).click(); await expect(page).toHaveURL(/period=last30/); await page.waitForTimeout(1500);
      r = await read(page); inter["reporting-period-change"]!.vals.push(r.cls); inter["reporting-period-change"]!.sh.push(...r.shifts);
      await page.goto(`${sc}/scout/results`, { waitUntil: "networkidle" }); await read(page);
      await page.goto("/orgs", { waitUntil: "networkidle" }); await read(page);
      await page.locator(`a[href^="/orgs/${seed.emptyOrgId}"]`).first().click(); await expect(page).toHaveURL(new RegExp(`/orgs/${seed.emptyOrgId}`)); await page.waitForTimeout(1500);
      r = await read(page); inter["workspace-switch"]!.vals.push(r.cls); inter["workspace-switch"]!.sh.push(...r.shifts);
      await ctx.close();
    }
    for (const [name, v] of Object.entries(inter)) record("interaction", name, vp.name, v.vals, v.sh);
  }
  writeFileSync(path.join(out, "layout-stability.json"), JSON.stringify({ when: new Date().toISOString(), note: "Laboratory measurements: local production build, synthetic fixtures, single machine, 5 fresh contexts per case. Not field data.", runsPerCase: RUNS, rows }, null, 1));
  const over = rows.filter((r) => (r.median as number) > 0.1);
  expect(over.map((r) => `${r.kind}:${r.name}:${r.viewport} median ${r.median} shifts ${JSON.stringify(r.sampleShifts)}`)).toEqual([]);
});
