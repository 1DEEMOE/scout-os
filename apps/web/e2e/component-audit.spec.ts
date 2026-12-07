import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { evidenceDir } from "./evidence-dir";

/**
 * Measures the implemented controls in a real browser and lists outliers. Not a pass/fail test: run with AUDIT_LABEL=<name>.
 * For every page, theme and size: control geometry (height, radius, font size), touch targets under 44 CSS px, text under 12 CSS px,
 * form controls without any accessible name, money rendered without tabular numerals, and horizontal overflow.
 */
const label = process.env.AUDIT_LABEL;
test.skip(!label, "audit: set AUDIT_LABEL");
const root = path.resolve(import.meta.dirname, "..");
const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { scoutOrgId: string; intelOrgId: string; emptyOrgId: string; password: string };
const env = { ...process.env, DATABASE_URL: process.env.E2E_DATABASE_URL ?? "postgres://app_user:app_dev_pw@localhost:5432/wos_e2e" };
const run = (file: string, ...args: string[]) => execFileSync("npx", ["tsx", `e2e/${file}`, ...args], { cwd: root, env, stdio: "pipe" });
const out = evidenceDir("component-audit");
const PAGES: [string, string, string][] = [
  ["command-center", seed.intelOrgId, ""], ["lead-finder", seed.intelOrgId, "/scout"], ["opportunities", seed.intelOrgId, "/scout/leads"], ["radar", seed.intelOrgId, "/scout/radar"],
  ["autopilot", seed.intelOrgId, "/scout/autopilot"], ["approvals", seed.intelOrgId, "/approvals"], ["results", seed.scoutOrgId, "/scout/results"], ["finance", seed.scoutOrgId, "/finance"],
  ["billing", seed.scoutOrgId, "/billing"], ["settings", seed.scoutOrgId, "/settings"], ["empty-command-center", seed.emptyOrgId, ""], ["empty-radar", seed.emptyOrgId, "/scout/radar"],
];
async function signIn(page: Page) {
  for (let attempt = 0; ; attempt++) {
    await page.goto("/sign-in"); await page.getByLabel("Email").fill("owner@e2e.test"); await page.getByLabel("Password").fill(seed.password); await page.getByRole("button", { name: "Sign in" }).click();
    try { await expect(page).toHaveURL(/\/orgs$/, { timeout: 5000 }); return; } catch (err) { if (attempt >= 5) throw err; await page.waitForTimeout(11_000); }
  }
}
test.beforeAll(() => { run("radar-seed.ts"); run("finance-fixture.ts", "--cleanup"); run("finance-fixture.ts"); mkdirSync(out, { recursive: true }); });
test.afterAll(() => { run("finance-fixture.ts", "--cleanup"); });

test("audit", async ({ browser }) => {
  test.setTimeout(900_000);
  const results: unknown[] = [];
  for (const theme of ["dark", "light"] as const) for (const [vp, size] of [["desktop", { width: 1440, height: 900 }], ["mobile", { width: 390, height: 844 }]] as const) {
    const ctx = await browser.newContext({ viewport: size, colorScheme: theme }); const page = await ctx.newPage(); await signIn(page);
    for (const [name, org, p] of PAGES) {
      await page.goto(`/orgs/${org}${p}`, { waitUntil: "networkidle" });
      const r = await page.evaluate(() => {
        const vis = (el: Element) => { const b = el.getBoundingClientRect(); const cs = getComputedStyle(el); return b.width > 0 && b.height > 0 && cs.visibility !== "hidden" && cs.display !== "none"; };
        const desc = (el: Element) => `${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""}${el.getAttribute("href") ? `[href=${el.getAttribute("href")!.slice(0, 40)}]` : ""} "${(el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 28)}"`;
        const controls = [...document.querySelectorAll("button, a[class*='rounded-full'], [role=button], input:not([type=hidden]):not([type=checkbox]):not([type=radio]), select, textarea")].filter(vis);
        const small = controls.filter((el) => { const b = el.getBoundingClientRect(); return b.height < 43.5 && !(el as HTMLElement).closest("[data-allow-small]"); }).map((el) => `${desc(el)} ${Math.round(el.getBoundingClientRect().width)}x${Math.round(el.getBoundingClientRect().height)}`);
        const tiny = new Map<string, number>(); const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) { const t = (n.textContent ?? "").trim(); const el = n.parentElement; if (!t || !el || !vis(el) || ["SCRIPT", "STYLE"].includes(el.tagName)) continue; const fs = parseFloat(getComputedStyle(el).fontSize); if (fs < 12) tiny.set(`${fs}px`, (tiny.get(`${fs}px`) ?? 0) + 1); }
        const unnamed = [...document.querySelectorAll("input:not([type=hidden]), select, textarea")].filter(vis).filter((el) => { const i = el as HTMLInputElement; return !(i.labels && i.labels.length) && !el.getAttribute("aria-label") && !el.getAttribute("aria-labelledby") && !el.getAttribute("title"); }).map(desc);
        const money = [...document.querySelectorAll("*")].filter((el) => el.children.length === 0 && /^[-−]?\$\d[\d,]*\.\d{2}$/.test((el.textContent ?? "").trim()) && vis(el));
        const moneyNoTnum = money.filter((el) => !getComputedStyle(el).fontVariantNumeric.includes("tabular-nums")).map((el) => desc(el));
        const radii = new Map<string, number>(); for (const el of controls.filter((c) => c.tagName === "BUTTON" || c.tagName === "INPUT" || c.tagName === "SELECT")) { const k = getComputedStyle(el).borderRadius; radii.set(k, (radii.get(k) ?? 0) + 1); }
        return { controls: controls.length, smallTargets: small.slice(0, 12), smallCount: small.length, tinyText: Object.fromEntries(tiny), unnamedControls: unnamed.slice(0, 8), moneyCount: money.length, moneyWithoutTabular: moneyNoTnum.slice(0, 8), controlRadii: Object.fromEntries(radii), overflowX: document.documentElement.scrollWidth > window.innerWidth + 1 };
      });
      results.push({ theme, vp, page: name, ...r });
    }
    await ctx.close();
  }
  writeFileSync(path.join(out, `${label}.json`), JSON.stringify({ label, when: new Date().toISOString(), results }, null, 1));
});
