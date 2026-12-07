import { execSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { evidenceDir } from "./evidence-dir";

/**
 * Batch D measurements. Gated by BATCHD_LABEL so the normal suite skips it.
 * Cold context per run (no cache), same seeded data, same viewport, N runs.
 * Writes docs/apex/evidence/batch-d/<label>.json. Lab numbers, not field data.
 */
const label = process.env.BATCHD_LABEL;
const RUNS = Number(process.env.BATCHD_RUNS ?? 5);
const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { orgId: string; intelOrgId: string; password: string };
const out = evidenceDir("batch-d");
const shots = path.join(out, label ?? "unlabelled");

async function signIn(page: Page) {
  for (let attempt = 0; ; attempt++) {
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill("owner@e2e.test");
    await page.getByLabel("Password").fill(seed.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    try { await expect(page).toHaveURL(/\/orgs$/, { timeout: 5000 }); return; } catch (err) { if (attempt >= 4) throw err; await page.waitForTimeout(11_000); }
  }
}

const probe = () => {
  const w = window as unknown as { __m: { cls: number; shifts: { value: number; t: number; nodes: string[] }[]; lcp: number } };
  w.__m = { cls: 0, shifts: [], lcp: 0 };
  const describe = (n: Node | null) => {
    const el = n as HTMLElement | null;
    if (!el || !el.tagName) return "?";
    const id = el.id ? `#${el.id}` : "";
    const cls = typeof el.className === "string" ? "." + el.className.split(/\s+/).slice(0, 3).join(".") : "";
    return `${el.tagName.toLowerCase()}${id}${cls}`.slice(0, 90);
  };
  new PerformanceObserver((l) => {
    for (const e of l.getEntries() as unknown as { value: number; startTime: number; hadRecentInput: boolean; sources?: { node: Node | null; previousRect: DOMRectReadOnly; currentRect: DOMRectReadOnly }[] }[]) {
      if (e.hadRecentInput) continue;
      w.__m.cls += e.value;
      w.__m.shifts.push({ value: Math.round(e.value * 10000) / 10000, t: Math.round(e.startTime), nodes: (e.sources ?? []).map((s) => `${describe(s.node)} y ${Math.round(s.previousRect.y)}->${Math.round(s.currentRect.y)} h ${Math.round(s.previousRect.height)}->${Math.round(s.currentRect.height)}`) });
    }
  }).observe({ type: "layout-shift", buffered: true });
  new PerformanceObserver((l) => { for (const e of l.getEntries()) w.__m.lcp = Math.max(w.__m.lcp, e.startTime); }).observe({ type: "largest-contentful-paint", buffered: true });
};

const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

test.skip(!label, "set BATCHD_LABEL to run the Batch D measurements");

test("today: repeated cold-load measurements", async ({ browser }) => {
  test.setTimeout(540_000);
  mkdirSync(shots, { recursive: true });
  execSync("npx tsx e2e/radar-seed.ts", { cwd: path.resolve(import.meta.dirname, ".."), env: process.env, stdio: "pipe" });
  const seedCtx = await browser.newContext();
  const sp = await seedCtx.newPage();
  await signIn(sp);
  const state = path.resolve(import.meta.dirname, "../test-results/batchd-state.json");
  mkdirSync(path.dirname(state), { recursive: true });
  await seedCtx.storageState({ path: state });
  await seedCtx.close();

  const results: Record<string, unknown> = {};
  const cases = [
    { key: "phone-390-seed", vp: { width: 390, height: 844 }, org: seed.orgId },
    { key: "phone-390-populated", vp: { width: 390, height: 844 }, org: seed.intelOrgId },
    { key: "desktop-1366-seed", vp: { width: 1366, height: 900 }, org: seed.orgId },
    { key: "desktop-1366-populated", vp: { width: 1366, height: 900 }, org: seed.intelOrgId },
  ];
  for (const c of cases.filter((x) => !process.env.BATCHD_ONLY || x.key.includes(process.env.BATCHD_ONLY))) {
    const runs: { cls: number; lcp: number; load: number; jsKB: number; shifts: unknown[] }[] = [];
    for (let i = 0; i < RUNS; i++) {
      const ctx = await browser.newContext({ storageState: state, viewport: c.vp, deviceScaleFactor: 1 });
      const page = await ctx.newPage();
      await page.addInitScript(probe);
      await page.goto(`/orgs/${c.org}`, { waitUntil: "load" });
      await page.waitForTimeout(2500);
      const m = await page.evaluate(() => {
        const w = window as unknown as { __m: { cls: number; lcp: number; shifts: unknown[] } };
        const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming;
        const js = (performance.getEntriesByType("resource") as PerformanceResourceTiming[]).filter((r) => r.initiatorType === "script" || /\.js(\?|$)/.test(r.name));
        return { cls: Math.round(w.__m.cls * 1000) / 1000, lcp: Math.round(w.__m.lcp), load: Math.round(nav.loadEventEnd), jsKB: Math.round(js.reduce((a, e) => a + (e.encodedBodySize || 0), 0) / 1024), shifts: w.__m.shifts };
      });
      if (i === 0) await page.screenshot({ path: path.join(shots, `${c.key}.png`), fullPage: true });
      runs.push(m);
      await ctx.close();
    }
    results[c.key] = {
      runs: runs.length,
      clsAll: runs.map((r) => r.cls),
      clsMedian: median(runs.map((r) => r.cls)),
      clsMax: Math.max(...runs.map((r) => r.cls)),
      lcpMedianMs: median(runs.map((r) => r.lcp)),
      loadMedianMs: median(runs.map((r) => r.load)),
      jsKB: runs[0]?.jsKB,
      shiftsRun1: runs[0]?.shifts,
    };
  }

  // Interaction responsiveness: client navigation between shell destinations (desktop, warm).
  const ctx = await browser.newContext({ storageState: state, viewport: { width: 1366, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(`/orgs/${seed.orgId}`);
  const nav = [] as { to: string; ms: number }[];
  writeFileSync(path.join(out, `${label}.json`), JSON.stringify({ label, runs: RUNS, results }, null, 2));
  for (const name of [/^Approvals/, /^Tasks/, /^Command Center/]) {
    const t0 = Date.now();
    await page.locator("#sidebar").getByRole("link", { name }).first().click();
    await page.waitForLoadState("load");
    await page.getByRole("heading", { level: 1 }).first().waitFor();
    nav.push({ to: String(name), ms: Date.now() - t0 });
  }
  results["navigationMs"] = nav;
  await ctx.close();

  writeFileSync(path.join(out, `${label}.json`), JSON.stringify({ label, runs: RUNS, results }, null, 2));
});

test("sidebar: per-block heights and scroll at five laptop heights", async ({ browser }) => {
  test.setTimeout(240_000);
  mkdirSync(shots, { recursive: true });
  const state = path.resolve(import.meta.dirname, "../test-results/batchd-state.json");
  const rows: unknown[] = [];
  for (const h of [600, 720, 768, 900, 1080]) {
    const ctx = await browser.newContext({ storageState: state, viewport: { width: 1440, height: h } });
    const page = await ctx.newPage();
    await page.goto(`/orgs/${seed.intelOrgId}/scout`);
    const m = await page.locator("#sidebar").evaluate((el) => {
      const inner = el.firstElementChild as HTMLElement;
      return {
        client: el.clientHeight,
        content: el.scrollHeight,
        scrolls: el.scrollHeight > el.clientHeight + 1,
        blocks: Array.from(inner.children).map((c) => ({ tag: c.tagName.toLowerCase() + (c.getAttribute("aria-label") ? `[${c.getAttribute("aria-label")}]` : ""), h: Math.round(c.getBoundingClientRect().height) })),
        navRows: Array.from(el.querySelectorAll("nav a, nav button")).map((r) => Math.round(r.getBoundingClientRect().height)).slice(0, 40),
        padTop: parseFloat(getComputedStyle(inner).paddingTop),
        gap: getComputedStyle(inner).rowGap,
      };
    });
    await page.screenshot({ path: path.join(shots, `sidebar-${h}.png`) });
    const sw = page.getByRole("button", { name: /switch workspace/i });
    const box = await sw.boundingBox();
    rows.push({ height: h, ...m, switcherVisibleWithoutScrolling: !!box && box.y >= 0 && box.y + box.height <= h });
    await ctx.close();
  }
  writeFileSync(path.join(out, `${label}-sidebar.json`), JSON.stringify({ label, rows }, null, 2));
});
