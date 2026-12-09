import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { evidenceDir } from "./evidence-dir";

/** Batch D screenshots and responsive metrics for Today. Gated by BATCHD_LABEL (set to the evidence folder name). */
const label = process.env.BATCHD_LABEL;
test.skip(!label, "set BATCHD_LABEL to capture");
const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { orgId: string; scoutOrgId: string; intelOrgId: string; emptyOrgId: string; password: string };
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

test("capture", async ({ browser }) => {
  test.setTimeout(900_000);
  mkdirSync(out, { recursive: true });
  const states = [["seed", seed.orgId], ["briefing", seed.scoutOrgId], ["populated", seed.intelOrgId], ["empty", seed.emptyOrgId]] as const;
  for (const scheme of ["dark", "light"] as const) {
    for (const [vp, size] of [["desktop", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }]] as const) {
      const ctx = await browser.newContext({ viewport: size, colorScheme: scheme, deviceScaleFactor: 1 });
      const page = await ctx.newPage();
      await signIn(page);
      for (const [name, org] of states) {
        await page.goto(`/orgs/${org}`, { waitUntil: "networkidle" });
        await page.screenshot({ path: path.join(out, `${vp}-${scheme}-today-${name}.png`), fullPage: true });
        await page.screenshot({ path: path.join(out, `${vp}-${scheme}-today-${name}-first-screen.png`) });
      }
      if (vp === "desktop") {
        await page.goto(`/orgs/${seed.intelOrgId}`, { waitUntil: "networkidle" });
        await page.getByRole("button", { name: /switch workspace/i }).click();
        await page.waitForTimeout(300);
        await page.screenshot({ path: path.join(out, `desktop-${scheme}-workspace-selector.png`) });
      }
      await ctx.close();
    }
  }
  // Sidebar at laptop heights (before/after pairs come from the baseline run of the same spec).
  for (const scheme of ["dark", "light"] as const) {
    for (const h of [600, 720, 768, 900, 1080]) {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: h }, colorScheme: scheme });
      const page = await ctx.newPage();
      await signIn(page);
      await page.goto(`/orgs/${seed.intelOrgId}`, { waitUntil: "networkidle" });
      await page.screenshot({ path: path.join(out, `sidebar-${scheme}-${h}.png`), clip: { x: 0, y: 0, width: 360, height: h } });
      await ctx.close();
    }
  }
  // Width sweep: overflow, narrow blocks (diagnostic) and axe, dark and light.
  const rows: unknown[] = [];
  for (const scheme of ["dark", "light"] as const) {
    for (const w of [320, 360, 390, 600, 768, 1024, 1280, 1440, 1920]) {
      const ctx = await browser.newContext({ viewport: { width: w, height: 900 }, colorScheme: scheme });
      const page = await ctx.newPage();
      await signIn(page);
      for (const [name, org] of states) {
        await page.goto(`/orgs/${org}`, { waitUntil: "networkidle" });
        const m = await page.evaluate(() => ({
          overflow: document.documentElement.scrollWidth - window.innerWidth,
          narrow: [...document.querySelectorAll<HTMLElement>("main p, main li, main dd, main h2, main h3")].filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.width < 96 && (el.textContent ?? "").trim().length > 12 && getComputedStyle(el).display !== "inline"; }).length,
        }));
        const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
        rows.push({ scheme, width: w, state: name, overflowPx: m.overflow, narrowBlocks: m.narrow, axe: r.violations.map((v) => v.id) });
      }
      await ctx.close();
    }
  }
  writeFileSync(path.join(out, "metrics.json"), JSON.stringify(rows, null, 2));
  const bad = (rows as { overflowPx: number; narrowBlocks: number; axe: string[] }[]).filter((r) => r.overflowPx > 0 || r.axe.length > 0);
  expect(bad).toEqual([]);
});
