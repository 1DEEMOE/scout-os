import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { evidenceDir } from "./evidence-dir";

/** G5: 9 widths x 5 heights x core pages. Page is loaded once per width, then resized through the heights (layout is re-measured each time). */
const root = path.resolve(import.meta.dirname, "..");
const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { scoutOrgId: string; intelOrgId: string; password: string };
const env = { ...process.env, DATABASE_URL: process.env.E2E_DATABASE_URL ?? "postgres://app_user:app_dev_pw@localhost:5432/wos_e2e" };
const run = (file: string, ...args: string[]) => execFileSync("npx", ["tsx", `e2e/${file}`, ...args], { cwd: root, env, stdio: "pipe" });
const out = evidenceDir("responsive-matrix");
const WIDTHS = [320, 375, 390, 430, 768, 1024, 1280, 1440, 1920];
const HEIGHTS = [600, 720, 768, 900, 1080];
const PAGES: [string, string, string][] = [
  ["command-center", seed.intelOrgId, ""], ["radar", seed.intelOrgId, "/scout/radar"], ["autopilot", seed.intelOrgId, "/scout/autopilot"],
  ["results", seed.scoutOrgId, "/scout/results"], ["settings", seed.scoutOrgId, "/settings"], ["billing", seed.scoutOrgId, "/billing"],
];
async function signIn(page: Page) {
  for (let attempt = 0; ; attempt++) {
    await page.goto("/sign-in"); await page.getByLabel("Email").fill("owner@e2e.test"); await page.getByLabel("Password").fill(seed.password); await page.getByRole("button", { name: "Sign in" }).click();
    try { await expect(page).toHaveURL(/\/orgs$/, { timeout: 5000 }); return; } catch (err) { if (attempt >= 5) throw err; await page.waitForTimeout(11_000); }
  }
}
test.beforeAll(() => { run("radar-seed.ts"); run("finance-fixture.ts", "--cleanup"); run("finance-fixture.ts"); mkdirSync(out, { recursive: true }); });
test.afterAll(() => { run("finance-fixture.ts", "--cleanup"); });

test("responsive matrix 9 widths x 5 heights", async ({ page }) => {
  test.setTimeout(540_000);
  await signIn(page);
  const rows: Record<string, unknown>[] = [];
  for (const [name, org, p] of PAGES) for (const w of WIDTHS) {
    await page.setViewportSize({ width: w, height: HEIGHTS[0]! }); await page.goto(`/orgs/${org}${p}`, { waitUntil: "networkidle" });
    for (const h of HEIGHTS) {
      await page.setViewportSize({ width: w, height: h });
      const r = await page.evaluate(() => {
        const vis = (el: Element) => { const b = el.getBoundingClientRect(); const cs = getComputedStyle(el); return b.width > 0 && b.height > 0 && cs.visibility !== "hidden" && cs.display !== "none"; };
        const clipped = [...document.querySelectorAll("button, a[href], input:not([type=hidden]), select, textarea, summary")].filter(vis).filter((el) => !el.closest("[class*='overflow-x-auto']")).filter((el) => { const b = el.getBoundingClientRect(); return b.right > innerWidth + 1 || b.left < -1; }).length;
        const fixed = [...document.querySelectorAll("*")].filter((el) => getComputedStyle(el).position === "fixed" && vis(el)).map((el) => { const b = el.getBoundingClientRect(); return (Math.min(b.bottom, innerHeight) - Math.max(b.top, 0)) * (Math.min(b.right, innerWidth) - Math.max(b.left, 0)) / (innerWidth * innerHeight); }).filter((c) => c < 0.95);
        const h1 = document.querySelector("h1"); const main = document.querySelector("main");
        const small = [...document.querySelectorAll("p, li, dd, dt, td, span, a, button")].filter(vis).filter((el) => el.children.length === 0 && (el.textContent ?? "").trim().length > 2 && parseFloat(getComputedStyle(el).fontSize) < 12).length;
        return { overflowX: document.documentElement.scrollWidth > innerWidth + 1, clipped, fixedMaxPct: Math.round(Math.max(0, ...fixed) * 100), h1: !!h1 && vis(h1), main: !!main, smallText: small };
      });
      rows.push({ page: name, w, h, ...r });
    }
  }
  writeFileSync(path.join(out, "matrix.json"), JSON.stringify({ when: new Date().toISOString(), widths: WIDTHS, heights: HEIGHTS, cells: rows.length, rows }, null, 1));
  const bad = rows.filter((r) => r.overflowX || (r.clipped as number) > 0 || !r.h1 || !r.main || (r.fixedMaxPct as number) > 40 || (r.smallText as number) > 0);
  expect(bad.map((r) => JSON.stringify(r))).toEqual([]);
});
