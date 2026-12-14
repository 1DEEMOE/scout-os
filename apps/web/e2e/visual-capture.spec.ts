import { execSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { evidenceDir } from "./evidence-dir";

/**
 * Before/after evidence, not a pass/fail test. Run only with VISUAL_LABEL=<before|after-phaseN>.
 * Same seed, role, viewports, theme and browser every time, so two labels are comparable.
 * Also records navigation timing, LCP, layout shift and script bytes per page (laboratory numbers, one run, one machine).
 */
const label = process.env.VISUAL_LABEL;
test.skip(!label, "evidence capture: set VISUAL_LABEL");

const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { intelOrgId: string; password: string };
const out = path.join(evidenceDir("visual"), label ?? "none");
const PAGES: [string, string][] = [
  ["today", ""], ["approvals", "/approvals"], ["tasks", "/tasks"], ["customers", "/sales"], ["inbox", "/inbox"], ["invoices", "/finance"],
  ["lead-finder", "/scout"], ["radar", "/scout/radar"], ["results", "/scout/results"], ["autopilot", "/scout/autopilot"], ["onboarding", "/scout/onboarding"],
  ["reviews", "/reviews"], ["settings", "/settings"], ["billing", "/billing"], ["analytics", "/analytics"],
];
const VIEWPORTS = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } } as const;

async function signIn(page: Page) {
  for (let attempt = 0; ; attempt++) {
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill("owner@e2e.test");
    await page.getByLabel("Password").fill(seed.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    try { await expect(page).toHaveURL(/\/orgs$/, { timeout: 5000 }); return; } catch (err) { if (attempt >= 4) throw err; await page.waitForTimeout(11_000); }
  }
}

test.beforeAll(() => { execSync("npx tsx e2e/radar-seed.ts", { cwd: path.resolve(import.meta.dirname, ".."), env: process.env, stdio: "pipe" }); mkdirSync(out, { recursive: true }); });

test("capture", async ({ browser }) => {
  test.setTimeout(600_000);
  const rows: unknown[] = [];
  for (const [vp, size] of Object.entries(VIEWPORTS)) {
    const ctx = await browser.newContext({ viewport: size, colorScheme: "dark", deviceScaleFactor: 1 });
    await ctx.addInitScript(() => {
      (window as unknown as { __m: { lcp: number; cls: number } }).__m = { lcp: 0, cls: 0 };
      new PerformanceObserver((l) => { for (const e of l.getEntries()) (window as never as { __m: { lcp: number } }).__m.lcp = e.startTime; }).observe({ type: "largest-contentful-paint", buffered: true });
      new PerformanceObserver((l) => { for (const e of l.getEntries() as unknown as { value: number; hadRecentInput: boolean }[]) if (!e.hadRecentInput) (window as never as { __m: { cls: number } }).__m.cls += e.value; }).observe({ type: "layout-shift", buffered: true });
    });
    const page = await ctx.newPage();
    // Public pages first, signed out.
    for (const [name, p] of [["sign-in", "/sign-in"], ["home", "/"], ["pricing", "/pricing"]] as const) {
      const r = await page.goto(p, { waitUntil: "networkidle" });
      await page.screenshot({ path: path.join(out, `${vp}-${name}.png`), fullPage: true });
      rows.push({ vp, name, status: r?.status() });
    }
    await signIn(page);
    for (const [name, suffix] of PAGES) {
      const t0 = Date.now();
      const r = await page.goto(`/orgs/${seed.intelOrgId}${suffix}`, { waitUntil: "networkidle" });
      const wall = Date.now() - t0;
      const m = await page.evaluate(() => {
        const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming;
        const js = performance.getEntriesByType("resource").filter((e) => /\.js(\?|$)/.test(e.name)) as PerformanceResourceTiming[];
        const w = window as unknown as { __m: { lcp: number; cls: number } };
        return { ttfb: Math.round(nav.responseStart), dcl: Math.round(nav.domContentLoadedEventEnd), load: Math.round(nav.loadEventEnd), lcp: Math.round(w.__m.lcp), cls: Math.round(w.__m.cls * 1000) / 1000, jsKB: Math.round(js.reduce((a, e) => a + (e.encodedBodySize || 0), 0) / 1024), scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth };
      });
      await page.screenshot({ path: path.join(out, `${vp}-${name}.png`), fullPage: true });
      rows.push({ vp, name, status: r?.status(), wallMs: wall, ...m, horizontalScroll: m.scrollW > m.innerW + 1 });
    }
    await ctx.close();
  }
  writeFileSync(path.join(out, "metrics.json"), JSON.stringify({ label, when: new Date().toISOString(), note: "one run, one machine, local production build, warm server: laboratory numbers, not field data", rows }, null, 1));
});
