import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { evidenceDir } from "./evidence-dir";

/** Batch E screenshots and Autopilot measurements. Gated by BATCHE_LABEL (the evidence folder name). Restores the settings it changes. */
const label = process.env.BATCHE_LABEL;
test.skip(!label, "set BATCHE_LABEL to capture");
const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { intelOrgId: string; emptyOrgId: string; password: string };
const out = path.join(evidenceDir("visual"), label ?? "x");

async function signIn(page: Page) {
  for (let attempt = 0; ; attempt++) {
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill("owner@e2e.test");
    await page.getByLabel("Password").fill(seed.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    try { await expect(page).toHaveURL(/\/orgs$/, { timeout: 5000 }); return; } catch (err) { if (attempt >= 4) throw err; await page.waitForTimeout(11_000); }
  }
}

test("capture autopilot", async ({ browser }) => {
  test.setTimeout(600_000);
  mkdirSync(out, { recursive: true });
  const metrics: Record<string, unknown>[] = [];
  const url = `/orgs/${seed.intelOrgId}/scout/autopilot`;
  for (const scheme of ["dark", "light"] as const) {
    for (const [vp, size] of [["desktop", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }]] as const) {
      const ctx = await browser.newContext({ viewport: size, colorScheme: scheme });
      const page = await ctx.newPage();
      await signIn(page);
      await page.addInitScript(() => { (window as unknown as { __cls: number }).__cls = 0; new PerformanceObserver((l) => { for (const e of l.getEntries() as unknown as { hadRecentInput: boolean; value: number }[]) if (!e.hadRecentInput) (window as unknown as { __cls: number }).__cls += e.value; }).observe({ type: "layout-shift", buffered: true }); });
      const t0 = Date.now();
      await page.goto(url, { waitUntil: "networkidle" });
      const loadMs = Date.now() - t0;
      await page.waitForTimeout(500);
      const cls = await page.evaluate(() => (window as unknown as { __cls: number }).__cls);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
      const domNodes = await page.evaluate(() => document.querySelectorAll("*").length);
      metrics.push({ scheme, vp, loadMs, cls, overflow, axeViolations: axe.violations.map((v) => v.id), domNodes });
      await page.screenshot({ path: path.join(out, `${vp}-${scheme}-autopilot-overview.png`), fullPage: true });
      await page.screenshot({ path: path.join(out, `${vp}-${scheme}-autopilot-first-screen.png`) });
      await page.locator("[data-control='research']").screenshot({ path: path.join(out, `${vp}-${scheme}-autopilot-capability.png`) }).catch(() => undefined);
      // Blocked state: Prepare drafts on without an approved category. Restored below.
      const sw = page.getByLabel(/Prepare drafts: (on|off)/);
      const was = await sw.isChecked();
      if (!was) await sw.click();
      await expect(page.getByLabel("Prepare drafts: on")).toBeChecked();
      await page.screenshot({ path: path.join(out, `${vp}-${scheme}-autopilot-capabilities-blocked.png`), fullPage: true });
      await page.getByText("Advanced settings", { exact: true }).click();
      await page.screenshot({ path: path.join(out, `${vp}-${scheme}-autopilot-advanced.png`), fullPage: true });
      if (!was) { await page.getByLabel("Prepare drafts: on").click(); await expect(page.getByLabel("Prepare drafts: off")).toBeVisible(); }
      if (vp === "desktop") {
        await page.goto(`/orgs/${seed.emptyOrgId}/scout/autopilot`, { waitUntil: "networkidle" });
        await page.screenshot({ path: path.join(out, `${vp}-${scheme}-autopilot-empty-org.png`), fullPage: true });
      }
      await ctx.close();
    }
  }
  writeFileSync(path.join(out, "autopilot-metrics.json"), JSON.stringify(metrics, null, 1));
});
