import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { evidenceDir } from "./evidence-dir";

// SUPPORTING evidence for WCAG 2.2 AA, measured by script: keyboard reachability and visible focus, reflow at 320 CSS px (400% zoom equivalent), target size,
// reduced-motion. It does NOT replace a person using a screen reader or a keyboard. The report lists what is still manual.
const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { intelOrgId: string; password: string };
const out = evidenceDir("a11y-support");
async function signIn(page: Page, email: string) {
  for (let attempt = 0; ; attempt++) {
    await page.goto("/sign-in"); await page.getByLabel("Email").fill(email); await page.getByLabel("Password").fill(seed.password); await page.getByRole("button", { name: "Sign in" }).click();
    try { await expect(page).toHaveURL(/\/orgs$/, { timeout: 5000 }); return; } catch (err) { if (attempt >= 4) throw err; await page.waitForTimeout(11_000); }
  }
}
test.beforeAll(() => { execSync("npx tsx e2e/radar-seed.ts", { cwd: path.resolve(import.meta.dirname, ".."), env: process.env, stdio: "pipe" }); });
const PAGES = ["scout/radar", "scout/results", "scout/autopilot", "scout/onboarding"];
const report: Record<string, unknown> = {};

test("keyboard, focus, reflow, target size and reduced motion on the acquisition pages", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page, "owner@e2e.test");
  for (const p of PAGES) {
    const r: Record<string, unknown> = {};
    await page.emulateMedia({ reducedMotion: "reduce" }); await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/orgs/${seed.intelOrgId}/${p}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    // keyboard: tab through; every stop must be visible, named, and show a focus indicator; focus must not get stuck
    const stops: { name: string; visible: boolean; indicator: boolean }[] = []; const seen = new Set<string>();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    for (let i = 0; i < 120; i++) {
      await page.keyboard.press("Tab");
      const s = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null; if (!el || el === document.body) return null;
        const b = el.getBoundingClientRect(); const cs = getComputedStyle(el);
        const name = (el.getAttribute("aria-label") || el.textContent || (el as HTMLInputElement).placeholder || el.getAttribute("title") || el.id || el.tagName).trim().replace(/\s+/g, " ").slice(0, 60);
        const label = (el as HTMLInputElement).labels?.[0]?.textContent?.trim();
        return { key: `${el.tagName}|${name}|${Math.round(b.x)}|${Math.round(b.y + scrollY)}`, name: label || name, visible: b.width > 0 && b.height > 0, indicator: (cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0) || cs.boxShadow !== "none" };
      });
      if (!s) continue; if (seen.has(s.key)) break; seen.add(s.key); stops.push(s);
    }
    r.tabStops = stops.length; r.stopNames = stops.map((x) => x.name); r.stopsWithoutName = stops.filter((s) => !s.name || /^(DIV|SPAN|INPUT|BUTTON|A)$/.test(s.name)).map((s) => s.name); r.stopsWithoutIndicator = stops.filter((s) => !s.indicator).map((s) => s.name); r.invisibleStops = stops.filter((s) => !s.visible).map((s) => s.name);
    expect(stops.length, `${p}: reachable by keyboard (stops: ${stops.map((x) => x.name).join(' | ')})`).toBeGreaterThan(2); expect(r.invisibleStops, `${p}: no invisible tab stops`).toEqual([]);
    expect(r.stopsWithoutIndicator, `${p}: every tab stop shows a focus indicator`).toEqual([]); expect(r.stopsWithoutName, `${p}: every tab stop has a name`).toEqual([]);
    // reflow at 320 css px
    await page.setViewportSize({ width: 320, height: 640 }); await page.goto(`/orgs/${seed.intelOrgId}/${p}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    r.reflow320NoHorizontalScroll = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
    expect(r.reflow320NoHorizontalScroll, `${p}: reflows at 320px`).toBe(true);
    await page.screenshot({ path: path.join(out, `${p.replace("/", "-")}-320.png`), fullPage: true });
    // target size (WCAG 2.2 SC 2.5.8 minimum 24x24; 44 is this product's own mobile standard)
    const small = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("button, a[href], input:not([type=hidden]), select, summary, textarea, [role=button]")].filter((el) => { const b = el.getBoundingClientRect(); const cs = getComputedStyle(el); return b.width > 0 && b.height > 0 && cs.visibility !== "hidden" && (b.width < 24 || b.height < 24) && !(el.tagName === "A" && cs.display === "inline"); }).map((el) => `${el.tagName} ${(el as HTMLInputElement).type ?? ""} ${Math.round(el.getBoundingClientRect().width)}x${Math.round(el.getBoundingClientRect().height)} ${(el.getAttribute("aria-label") || (el as HTMLInputElement).name || el.id || el.textContent || "").trim().slice(0, 40)}`));
    const under44 = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("button, summary, select")].filter((el) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0 && b.height < 44; }).map((el) => `${el.tagName} ${(el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 40)}`));
    r.inlineLinksExemptUnderSC258 = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("a[href]")].filter((el) => { const b = el.getBoundingClientRect(); return b.height > 0 && b.height < 24 && getComputedStyle(el).display === "inline"; }).length);
    r.under24px = small; r.buttonsUnder44px = under44; expect(small, `${p}: no target under 24x24`).toEqual([]);
    // reduced motion: nothing infinite or long-running
    r.runningAnimations = await page.evaluate(() => document.getAnimations().filter((a) => (a.effect?.getComputedTiming().iterations ?? 1) === Infinity || Number(a.effect?.getComputedTiming().duration ?? 0) > 500).length);
    expect(r.runningAnimations, `${p}: reduced-motion honoured`).toBe(0);
    report[p] = r;
  }
  writeFileSync(path.join(out, "report.json"), JSON.stringify({ label: "Scripted supporting checks; NOT a manual screen-reader or keyboard audit", pages: report }, null, 2));
});
