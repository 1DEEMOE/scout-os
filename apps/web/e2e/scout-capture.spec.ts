import { execSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { evidenceDir } from "./evidence-dir";

/**
 * Batch B evidence for the Live Opportunity Engine. Not a pass/fail test: run only with VISUAL_LABEL_B=<label>.
 * Same seed, owner role and browser as the before-39b3d90 baseline. Adds light theme, an empty workspace,
 * a width sweep (320 to 1920) and automated checks for overflow, word-per-line wrapping and axe violations.
 */
const label = process.env.VISUAL_LABEL_B;
test.skip(!label, "evidence capture: set VISUAL_LABEL_B");

const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { intelOrgId: string; scoutOrgId: string; emptyOrgId: string; password: string };
const out = path.join(evidenceDir("visual"), label ?? "none");
const WIDTHS = [320, 390, 768, 1024, 1280, 1440, 1920];

async function signIn(page: Page) {
  for (let attempt = 0; ; attempt++) {
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill("owner@e2e.test");
    await page.getByLabel("Password").fill(seed.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    try { await expect(page).toHaveURL(/\/orgs$/, { timeout: 5000 }); return; } catch (err) { if (attempt >= 4) throw err; await page.waitForTimeout(11_000); }
  }
}

/** Blocks of prose narrower than 96px: the "one word per line" failure. */
const narrowBlocks = (page: Page) => page.evaluate(() => {
  const bad: string[] = [];
  for (const el of document.querySelectorAll<HTMLElement>("main a, main p, main dd, main li > span, main td")) {
    const t = (el.innerText ?? "").trim();
    if (t.length < 24 || getComputedStyle(el).display === "inline") continue;
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.width < 96) bad.push(`${Math.round(r.width)}px: ${t.slice(0, 40)}`);
  }
  return bad;
});

test.beforeAll(() => { execSync("npx tsx e2e/radar-seed.ts", { cwd: path.resolve(import.meta.dirname, ".."), env: process.env, stdio: "pipe" }); mkdirSync(out, { recursive: true }); });

test("capture", async ({ browser }) => {
  test.setTimeout(900_000);
  const rows: unknown[] = [];
  for (const scheme of ["dark", "light"] as const) {
    for (const [vp, size] of [["desktop", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }]] as const) {
      const ctx = await browser.newContext({ viewport: size, colorScheme: scheme, deviceScaleFactor: 1 });
      const page = await ctx.newPage();
      await signIn(page);
      const shots: [string, string][] = [
        ["overview", `/orgs/${seed.intelOrgId}/scout`], ["leads", `/orgs/${seed.intelOrgId}/scout/leads`],
        ["radar", `/orgs/${seed.intelOrgId}/scout/radar`], ["empty-overview", `/orgs/${seed.emptyOrgId}/scout`], ["empty-leads", `/orgs/${seed.emptyOrgId}/scout/leads`], ["empty-radar", `/orgs/${seed.emptyOrgId}/scout/radar`], ["radar-failed-scan", `/orgs/${seed.scoutOrgId}/scout/radar`],
      ];
      for (const [name, url] of shots) {
        await page.goto(url, { waitUntil: "networkidle" });
        await page.screenshot({ path: path.join(out, `${vp}-${scheme}-${name}.png`), fullPage: true });
      }
      await page.goto(`/orgs/${seed.intelOrgId}/scout/leads`, { waitUntil: "networkidle" });
      await page.getByRole("list", { name: "Lead list" }).locator(":scope > li").first().getByRole("link").click();
      await page.waitForLoadState("networkidle");
      await page.screenshot({ path: path.join(out, `${vp}-${scheme}-leads-selected.png`), fullPage: true });
      await page.getByRole("link", { name: "Open full record" }).click();
      await page.waitForLoadState("networkidle");
      await page.screenshot({ path: path.join(out, `${vp}-${scheme}-record.png`), fullPage: true });
      for (const name of ["Metro Auto Sales", "Peachtree Cab Co"]) {
        await page.goto(`/orgs/${seed.intelOrgId}/scout/radar`, { waitUntil: "networkidle" });
        await page.getByRole("link", { name: new RegExp(name) }).click();
        await page.waitForLoadState("networkidle");
        await page.screenshot({ path: path.join(out, `${vp}-${scheme}-radar-selected-${name.split(" ")[0]!.toLowerCase()}.png`), fullPage: true });
      }
      await ctx.close();
    }
  }
  // Width sweep, dark theme, populated and empty.
  for (const w of WIDTHS) {
    const ctx = await browser.newContext({ viewport: { width: w, height: 900 }, colorScheme: "dark" });
    const page = await ctx.newPage();
    await signIn(page);
    for (const [name, url] of [["overview", `/orgs/${seed.intelOrgId}/scout`], ["leads", `/orgs/${seed.intelOrgId}/scout/leads`], ["empty-leads", `/orgs/${seed.emptyOrgId}/scout/leads`]] as const) {
      await page.goto(url, { waitUntil: "networkidle" });
      let selected = false;
      if (name === "leads") { await page.getByRole("list", { name: "Lead list" }).locator(":scope > li").first().getByRole("link").click(); await page.waitForLoadState("networkidle"); selected = true; }
      const m = await page.evaluate(() => ({ scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth, h: document.documentElement.scrollHeight }));
      const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
      rows.push({ width: w, page: name, selected, pageHeight: m.h, horizontalOverflowPx: Math.max(0, m.scrollW - m.innerW), narrowBlocks: await narrowBlocks(page), axe: axe.violations.map((v) => `${v.id} (${v.nodes.length})`) });
    }
    await ctx.close();
  }
  writeFileSync(path.join(out, "metrics.json"), JSON.stringify({ label, when: new Date().toISOString(), note: "one run, one machine, local production build: laboratory numbers; axe is automated only and does not establish WCAG conformance", rows }, null, 2));
});
