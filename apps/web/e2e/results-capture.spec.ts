import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { evidenceDir } from "./evidence-dir";

/**
 * Batch F screenshots and measurements: Results with SYNTHETIC financial fixtures, populated Autopilot, workspace selector with long names.
 * Gated by BATCHF_LABEL (the evidence folder name). Writes synthetic rows to the disposable e2e database and removes them afterwards.
 */
const label = process.env.BATCHF_LABEL;
test.skip(!label, "set BATCHF_LABEL to capture");
const root = path.resolve(import.meta.dirname, "..");
const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { intelOrgId: string; scoutOrgId: string; emptyOrgId: string; password: string };
const out = path.join(evidenceDir("visual"), label ?? "x");
const env = { ...process.env, DATABASE_URL: process.env.E2E_DATABASE_URL ?? "postgres://app_user:app_dev_pw@localhost:5432/wos_e2e" };
const run = (file: string, ...args: string[]) => execFileSync("npx", ["tsx", `e2e/${file}`, ...args], { cwd: root, env, stdio: "pipe" });
const admin = process.env.E2E_ADMIN_DATABASE_URL ?? "postgres://postgres@127.0.0.1:5432/wos_e2e";
const LONG = "Northside Commercial Fleet Glass and Windshield Replacement Services of Greater Atlanta (synthetic)";

async function signIn(page: Page) {
  for (let attempt = 0; ; attempt++) {
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill("owner@e2e.test");
    await page.getByLabel("Password").fill(seed.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    try { await expect(page).toHaveURL(/\/orgs$/, { timeout: 5000 }); return; } catch (err) { if (attempt >= 4) throw err; await page.waitForTimeout(11_000); }
  }
}
const sql = (q: string) => execFileSync("psql", [admin, "-v", "ON_ERROR_STOP=1", "-tA", "-c", q], { stdio: "pipe" }).toString().trim();

test.beforeAll(() => { run("radar-seed.ts"); run("finance-fixture.ts", "--cleanup"); run("autopilot-fixture.ts", "--cleanup"); });
test.afterAll(() => { run("finance-fixture.ts", "--cleanup"); run("autopilot-fixture.ts", "--cleanup"); });

test("capture results, autopilot, selector", async ({ browser }) => {
  test.setTimeout(900_000);
  mkdirSync(out, { recursive: true });
  const metrics: Record<string, unknown>[] = [];
  const results = `/orgs/${seed.scoutOrgId}/scout/results`;
  const measure = async (page: Page, name: string, scheme: string, vp: string) => {
    const t0 = Date.now(); await page.goto(name, { waitUntil: "networkidle" }); const loadMs = Date.now() - t0;
    await page.waitForTimeout(400);
    const cls = await page.evaluate(() => (window as unknown as { __cls?: number }).__cls ?? 0);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    const nodes = await page.evaluate(() => document.querySelectorAll("*").length);
    metrics.push({ page: name.split("/").slice(-1)[0], scheme, vp, loadMs, cls, overflow, axe: axe.violations.map((v) => v.id), nodes });
  };
  for (const phase of ["empty", "populated"] as const) {
    if (phase === "populated") { run("finance-fixture.ts"); run("autopilot-fixture.ts"); }
    for (const scheme of ["dark", "light"] as const) {
      for (const [vp, size] of [["desktop", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }]] as const) {
        const ctx = await browser.newContext({ viewport: size, colorScheme: scheme });
        const page = await ctx.newPage();
        await signIn(page);
        await page.addInitScript(() => { (window as unknown as { __cls: number }).__cls = 0; new PerformanceObserver((l) => { for (const e of l.getEntries() as unknown as { hadRecentInput: boolean; value: number }[]) if (!e.hadRecentInput) (window as unknown as { __cls: number }).__cls += e.value; }).observe({ type: "layout-shift", buffered: true }); });
        await measure(page, results, scheme, `${vp}-${phase}`);
        await page.screenshot({ path: path.join(out, `${vp}-${scheme}-results-${phase}.png`), fullPage: true });
        if (phase === "populated") {
          await page.screenshot({ path: path.join(out, `${vp}-${scheme}-results-first-screen.png`) });
          await measure(page, `/orgs/${seed.scoutOrgId}/scout/autopilot`, scheme, `${vp}-${phase}`);
          await page.screenshot({ path: path.join(out, `${vp}-${scheme}-autopilot-populated.png`), fullPage: true });
          await page.locator("[data-draft]").first().screenshot({ path: path.join(out, `${vp}-${scheme}-autopilot-draft-card.png`) }).catch(() => undefined);
          if (vp === "desktop") {
            // Consistency: Today's recorded-collected figure must equal Results' net collected.
            await page.goto(results, { waitUntil: "networkidle" });
            const net = (await page.getByText("Net collected", { exact: true }).first().locator("xpath=following-sibling::dd").first().innerText()).trim();
            await page.goto(`/orgs/${seed.scoutOrgId}`, { waitUntil: "networkidle" });
            const today = await page.locator("main").innerText();
            metrics.push({ consistency: "today-vs-results", resultsNetCollected: net, todayContainsIt: today.includes(net) });
            await page.screenshot({ path: path.join(out, `${vp}-${scheme}-today-with-revenue.png`), fullPage: true });
          }
        }
        await ctx.close();
      }
    }
  }
  // Workspace selector with long names (original names restored afterwards).
  const names = sql(`SELECT id || '|' || name FROM organizations WHERE id IN ('${seed.intelOrgId}', '${seed.scoutOrgId}')`).split("\n").map((l) => l.split("|"));
  try {
    sql(`UPDATE organizations SET name = '${LONG}' WHERE id IN ('${seed.intelOrgId}', '${seed.scoutOrgId}')`);
    for (const scheme of ["dark", "light"] as const) {
      for (const [vp, size] of [["desktop", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }]] as const) {
        const ctx = await browser.newContext({ viewport: size, colorScheme: scheme });
        const page = await ctx.newPage();
        await signIn(page);
        await page.goto(`/orgs/${seed.intelOrgId}`, { waitUntil: "networkidle" });
        if (vp === "desktop") { await page.getByRole("button", { name: /switch workspace/i }).click(); await page.waitForTimeout(300); }
        else { await page.getByRole("button", { name: /more/i }).first().click(); await page.getByRole("heading", { name: "Workspace", exact: true }).scrollIntoViewIfNeeded(); await page.waitForTimeout(300); }
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        metrics.push({ selector: `${vp}-${scheme}`, overflow });
        await page.screenshot({ path: path.join(out, `${vp}-${scheme}-workspace-selector-long.png`) });
        await ctx.close();
      }
    }
  } finally {
    for (const [id, name] of names) sql(`UPDATE organizations SET name = '${(name ?? "").replace(/'/g, "''")}' WHERE id = '${id}'`);
  }
  writeFileSync(path.join(out, "batch-f-metrics.json"), JSON.stringify(metrics, null, 1));
});
