import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { evidenceDir } from "./evidence-dir";

/**
 * Batch G acceptance captures: real browser screenshots of the implemented application at native resolution (device scale 1).
 * Not a pass/fail test. Run only with FINAL_LABEL=<name>. Same data, viewports and browser for every label.
 * Themes: the app follows the system setting, so each context sets it. Data is synthetic (the e2e seed and the synthetic finance fixture).
 */
const label = process.env.FINAL_LABEL;
test.skip(!label, "evidence capture: set FINAL_LABEL");
const root = path.resolve(import.meta.dirname, "..");
const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { orgId: string; scoutOrgId: string; intelOrgId: string; emptyOrgId: string; password: string };
const env = { ...process.env, DATABASE_URL: process.env.E2E_DATABASE_URL ?? "postgres://app_user:app_dev_pw@localhost:5432/wos_e2e" };
const run = (file: string, ...args: string[]) => execFileSync("npx", ["tsx", `e2e/${file}`, ...args], { cwd: root, env, stdio: "pipe" });
const out = path.join(evidenceDir("final"), label ?? "none");
const SIZES = { desktop: { width: 1440, height: 900 }, mobile: { width: 390, height: 844 } } as const;
const THEMES = ["dark", "light"] as const;

async function signIn(page: Page, email: string) {
  for (let attempt = 0; ; attempt++) {
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(seed.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    try { await expect(page).toHaveURL(/\/orgs$/, { timeout: 5000 }); return; } catch (err) { if (attempt >= 5) throw err; await page.waitForTimeout(11_000); }
  }
}

type Shot = { name: string; org: string; path: string };
const O = seed;
const OWNER_SHOTS: Shot[] = [
  { name: "command-center", org: O.intelOrgId, path: "" },
  { name: "lead-finder", org: O.intelOrgId, path: "/scout" },
  { name: "opportunities", org: O.intelOrgId, path: "/scout/leads" },
  { name: "radar", org: O.intelOrgId, path: "/scout/radar" },
  { name: "autopilot", org: O.intelOrgId, path: "/scout/autopilot" },
  { name: "approvals", org: O.intelOrgId, path: "/approvals" },
  { name: "results-all-history", org: O.scoutOrgId, path: "/scout/results" },
  { name: "results-this-month", org: O.scoutOrgId, path: "/scout/results?period=month" },
  { name: "results-year-to-date", org: O.scoutOrgId, path: "/scout/results?period=ytd" },
  { name: "finance", org: O.scoutOrgId, path: "/finance" },
  { name: "billing", org: O.scoutOrgId, path: "/billing" },
  { name: "settings", org: O.scoutOrgId, path: "/settings" },
  { name: "empty-command-center", org: O.emptyOrgId, path: "" },
  { name: "empty-radar", org: O.emptyOrgId, path: "/scout/radar" },
  { name: "empty-results", org: O.emptyOrgId, path: "/scout/results" },
  { name: "empty-autopilot", org: O.emptyOrgId, path: "/scout/autopilot" },
];
const VIEWER_SHOTS: Shot[] = [
  { name: "restricted-command-center", org: O.scoutOrgId, path: "" },
  { name: "restricted-results", org: O.scoutOrgId, path: "/scout/results" },
  { name: "restricted-autopilot", org: O.scoutOrgId, path: "/scout/autopilot" },
  { name: "restricted-radar", org: O.scoutOrgId, path: "/scout/radar" },
];

test.beforeAll(() => { run("radar-seed.ts"); run("finance-fixture.ts", "--cleanup"); run("finance-fixture.ts"); mkdirSync(out, { recursive: true }); });
test.afterAll(() => { run("finance-fixture.ts", "--cleanup"); });

async function metrics(page: Page) {
  return page.evaluate(() => ({ overflowX: document.documentElement.scrollWidth > window.innerWidth + 1, scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth, title: document.title, h1: document.querySelector("h1")?.textContent?.trim() ?? null }));
}
async function shoot(ctx: BrowserContext, theme: string, vp: string, email: string, shots: Shot[], rows: unknown[]) {
  const page = await ctx.newPage();
  await signIn(page, email);
  for (const s of shots) {
    const r = await page.goto(`/orgs/${s.org}${s.path}`, { waitUntil: "networkidle" });
    await page.screenshot({ path: path.join(out, `${theme}-${vp}-${s.name}.png`), fullPage: true });
    rows.push({ theme, vp, user: email, name: s.name, status: r?.status(), ...(await metrics(page)) });
  }
  return page;
}

test("capture", async ({ browser }) => {
  test.setTimeout(1_500_000);
  const rows: unknown[] = [];
  for (const theme of THEMES) for (const [vp, size] of Object.entries(SIZES)) {
    const ctx = await browser.newContext({ viewport: size, colorScheme: theme, deviceScaleFactor: 1 });
    const page = await shoot(ctx, theme, vp, "owner@e2e.test", OWNER_SHOTS, rows);
    // a business record with its research and evidence, opened from the radar list
    await page.goto(`/orgs/${O.intelOrgId}/scout/radar`, { waitUntil: "networkidle" });
    const first = page.locator(`a[href*="/scout/radar?selected="]`).first();
    if (await first.count()) { await first.click(); await page.waitForLoadState("networkidle"); await page.screenshot({ path: path.join(out, `${theme}-${vp}-business-record.png`), fullPage: true }); rows.push({ theme, vp, name: "business-record", ...(await metrics(page)) }); }
    // workspace list and a workspace switch
    await page.goto("/orgs", { waitUntil: "networkidle" });
    await page.screenshot({ path: path.join(out, `${theme}-${vp}-workspace-list.png`), fullPage: true }); rows.push({ theme, vp, name: "workspace-list", ...(await metrics(page)) });
    // loading state: hold the server-component response on a client-side navigation and capture what the person sees meanwhile
    await page.goto(`/orgs/${O.intelOrgId}/scout`, { waitUntil: "networkidle" });
    let release: () => void = () => {}; const gate = new Promise<void>((r) => { release = r; });
    await page.route(/\/scout\/results(\?|$)/, async (route) => { if (route.request().headers()["rsc"]) await gate; await route.continue(); });
    const link = page.locator(`a[href$="/scout/results"]:visible`).first();
    if (await link.count()) { await link.click({ timeout: 10_000 }).catch(() => undefined); await page.waitForTimeout(800); await page.screenshot({ path: path.join(out, `${theme}-${vp}-loading-results.png`), fullPage: false }); rows.push({ theme, vp, name: "loading-results", ...(await metrics(page)) }); }
    release(); await page.unroute(/\/scout\/results(\?|$)/).catch(() => {});
    await ctx.close();
    const vctx = await browser.newContext({ viewport: size, colorScheme: theme, deviceScaleFactor: 1 });
    await shoot(vctx, theme, vp, "viewer@e2e.test", VIEWER_SHOTS, rows);
    await vctx.close();
  }
  writeFileSync(path.join(out, "manifest.json"), JSON.stringify({ label, when: new Date().toISOString(), note: "Synthetic data. One browser, device scale 1, local production build.", shots: rows }, null, 1));
});
