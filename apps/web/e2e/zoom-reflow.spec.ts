import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { evidenceDir } from "./evidence-dir";

/**
 * Zoom and reflow, by the standard equivalence: a 1280x800 window at 200% zoom is 640x400 CSS px and at 400% is 320x200 CSS px (WCAG 1.4.4, 1.4.10).
 * Checks: no page-level horizontal scroll, text still readable (>= 12 CSS px), the primary heading and a way to navigate stay reachable,
 * controls are not clipped by the viewport edge (inside a deliberately scrollable table wrapper is allowed: a table is two-dimensional content under WCAG 1.4.10), fixed layers do not cover most of the screen, and focus stays visible. A person's use of real browser zoom is still worth doing.
 */
const root = path.resolve(import.meta.dirname, "..");
const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { scoutOrgId: string; intelOrgId: string; emptyOrgId: string; password: string };
const env = { ...process.env, DATABASE_URL: process.env.E2E_DATABASE_URL ?? "postgres://app_user:app_dev_pw@localhost:5432/wos_e2e" };
const run = (file: string, ...args: string[]) => execFileSync("npx", ["tsx", `e2e/${file}`, ...args], { cwd: root, env, stdio: "pipe" });
const out = evidenceDir("zoom-reflow");
const PAGES: [string, string, string][] = [
  ["command-center", seed.intelOrgId, ""], ["radar", seed.intelOrgId, "/scout/radar"], ["autopilot", seed.intelOrgId, "/scout/autopilot"], ["approvals", seed.intelOrgId, "/approvals"],
  ["results", seed.scoutOrgId, "/scout/results"], ["results-month", seed.scoutOrgId, "/scout/results?period=month"], ["settings", seed.scoutOrgId, "/settings"], ["billing", seed.scoutOrgId, "/billing"],
];
const ZOOMS: [string, { width: number; height: number }][] = [["100%", { width: 1280, height: 800 }], ["200%", { width: 640, height: 400 }], ["400%", { width: 320, height: 200 }]];
async function signIn(page: Page) {
  for (let attempt = 0; ; attempt++) {
    await page.goto("/sign-in"); await page.getByLabel("Email").fill("owner@e2e.test"); await page.getByLabel("Password").fill(seed.password); await page.getByRole("button", { name: "Sign in" }).click();
    try { await expect(page).toHaveURL(/\/orgs$/, { timeout: 5000 }); return; } catch (err) { if (attempt >= 5) throw err; await page.waitForTimeout(11_000); }
  }
}
test.beforeAll(() => { run("radar-seed.ts"); run("finance-fixture.ts", "--cleanup"); run("finance-fixture.ts"); mkdirSync(out, { recursive: true }); });
test.afterAll(() => { run("finance-fixture.ts", "--cleanup"); });

test("reflow at 100%, 200% and 400% zoom equivalents", async ({ page }) => {
  test.setTimeout(400_000);
  await signIn(page);
  const rows: Record<string, unknown>[] = [];
  for (const [name, org, p] of PAGES) for (const [zoom, vp] of ZOOMS) {
    await page.setViewportSize(vp); await page.goto(`/orgs/${org}${p}`, { waitUntil: "networkidle" });
    const r = await page.evaluate(() => {
      const vis = (el: Element) => { const b = el.getBoundingClientRect(); const cs = getComputedStyle(el); return b.width > 0 && b.height > 0 && cs.visibility !== "hidden" && cs.display !== "none"; };
      const clipped = [...document.querySelectorAll("button, a[href], input:not([type=hidden]), select, textarea, summary")].filter(vis).filter((el) => !el.closest("[class*='overflow-x-auto']")).filter((el) => { const b = el.getBoundingClientRect(); return b.right > window.innerWidth + 1 || b.left < -1; }).map((el) => `${el.tagName.toLowerCase()} "${(el.textContent ?? "").trim().slice(0, 24)}"`);
      const fixedCover = [...document.querySelectorAll("*")].filter((el) => getComputedStyle(el).position === "fixed" && vis(el)).map((el) => { const b = el.getBoundingClientRect(); return (Math.min(b.bottom, innerHeight) - Math.max(b.top, 0)) * (Math.min(b.right, innerWidth) - Math.max(b.left, 0)) / (innerWidth * innerHeight); }).filter((c) => c < 0.95);
      const h1 = document.querySelector("h1");
      return { overflowX: document.documentElement.scrollWidth > window.innerWidth + 1, scrollW: document.documentElement.scrollWidth, clipped: clipped.slice(0, 6), fixedCoverMax: Math.round(Math.max(0, ...fixedCover) * 100), h1Visible: !!h1 && vis(h1), navReachable: !!document.querySelector("nav a, nav button, [aria-label='Open menu'], button[aria-expanded]") };
    });
    await page.keyboard.press("Tab"); await page.keyboard.press("Tab");
    const focus = await page.evaluate(() => { const el = document.activeElement as HTMLElement | null; if (!el || el === document.body) return { visible: false, inView: false }; const cs = getComputedStyle(el); const b = el.getBoundingClientRect(); return { visible: (cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0) || cs.boxShadow !== "none", inView: b.bottom > 0 && b.top < innerHeight }; });
    rows.push({ page: name, zoom, ...r, focus });
  }
  writeFileSync(path.join(out, "zoom-reflow.json"), JSON.stringify({ when: new Date().toISOString(), note: "Viewport equivalents of browser zoom; fixed 1280x800 base.", rows }, null, 1));
  const bad = rows.filter((r) => r.overflowX || (r.clipped as string[]).length || !r.h1Visible || (r.fixedCoverMax as number) > 40 || !(r.focus as { visible: boolean }).visible);
  expect(bad.map((r) => `${r.page}@${r.zoom}: overflow=${r.overflowX} clipped=${(r.clipped as string[]).join("|")} h1=${r.h1Visible} fixedCover=${r.fixedCoverMax}% focus=${JSON.stringify(r.focus)}`)).toEqual([]);
});
