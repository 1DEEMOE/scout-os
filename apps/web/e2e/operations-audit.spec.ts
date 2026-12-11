import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { evidenceDir } from "./evidence-dir";

/**
 * Phase 5 operations audit: every operational route, as an owner, desktop and phone, light and dark.
 * Records automated accessibility violations (axe, WCAG 2.2 AA tags), horizontal overflow at 390 px, and LAB load timings from the browser's own
 * Navigation Timing and layout-shift entries. Lab timings on a loopback server prove no regression on this machine; they are not field performance.
 * Axe finds only part of the possible problems; this is not a WCAG conformance claim and says nothing about screen-reader use.
 * With OPS_STRICT=1 any violation or overflow fails the test (the regression setting). Without it the run only writes evidence.
 */
const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { emptyOrgId: string; scoutOrgId: string; intelOrgId: string; opsOrgId: string; password: string };
const strict = process.env.OPS_STRICT === "1";
const label = process.env.OPS_LABEL ?? "run";
test.describe.configure({ mode: "serial" });

const ROUTES = ["", "/approvals", "/tasks", "/sales", "/inbox", "/jobs", "/jobs/new", "/dispatch", "/finance", "/reviews", "/settings", "/settings/money", "/settings/notifications", "/settings/front-desk", "/analytics", "/billing", "/scout/start", "/scout/radar", "/scout/results", "/scout/autopilot"];

async function signIn(page: Page, email: string) {
  for (let attempt = 0; ; attempt++) {
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(seed.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    try { await expect(page).toHaveURL(/\/orgs$/, { timeout: 5000 }); return; } catch (err) { if (attempt >= 3) throw err; await page.waitForTimeout(61_000); }
  }
}

type Row = { route: string; org: string; viewport: string; scheme: string; status: number | null; violations: string[]; overflow: boolean; domContentLoadedMs: number | null; loadMs: number | null; cls: number | null };

test("operations audit", async ({ browser }) => {
  test.setTimeout(560_000);
  const rows: Row[] = [];
  const shots = evidenceDir(`operations-${label}`);
  for (const [vpName, vp] of [["desktop", { width: 1366, height: 900 }], ["phone", { width: 390, height: 844 }]] as const) {
    for (const scheme of ["light", "dark"] as const) {
      const ctx = await browser.newContext({ viewport: vp, colorScheme: scheme, hasTouch: vpName === "phone" }); const page = await ctx.newPage();
      await signIn(page, "owner@e2e.test");
      for (const [orgName, orgId] of [["scout-workspace", seed.scoutOrgId], ["empty-workspace", seed.emptyOrgId], ["hvac-operations", seed.opsOrgId]] as const) {
        let routes = ROUTES;
        if (orgName === "hvac-operations") { await page.goto(`/orgs/${orgId}/jobs`); const href = await page.locator(`a[href*="/jobs/"]`).first().getAttribute("href").catch(() => null); if (href) routes = [...ROUTES, href.replace(`/orgs/${orgId}`, "")]; }
        for (const r of routes) {
          const res = await page.goto(`/orgs/${orgId}${r}`, { waitUntil: "load" }).catch(() => null);
          await page.waitForLoadState("networkidle").catch(() => undefined);
          const status = res?.status() ?? null;
          const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
          const t = await page.evaluate(() => { const n = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined; const cls = (performance.getEntriesByType("layout-shift") as unknown as { value: number; hadRecentInput: boolean }[]).filter((e) => !e.hadRecentInput).reduce((a, e) => a + e.value, 0); return { dcl: n ? Math.round(n.domContentLoadedEventEnd) : null, load: n ? Math.round(n.loadEventEnd) : null, cls: Math.round(cls * 1000) / 1000 }; });
          rows.push({ route: r || "/", org: orgName, viewport: vpName, scheme, status, violations: axe.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.slice(0, 2).map((n) => n.target.join(" ")).join(" | ")}`), overflow, domContentLoadedMs: t.dcl, loadMs: t.load, cls: t.cls });
        }
      }
      if (vpName === "phone" && scheme === "dark") for (const r of ["/inbox", "/jobs", "/dispatch", "/finance", "/sales"]) { await page.goto(`/orgs/${r === "/jobs" || r === "/dispatch" ? seed.opsOrgId : seed.scoutOrgId}${r}`); await page.waitForLoadState("networkidle").catch(() => undefined); await page.screenshot({ path: path.join(shots, `phone-dark${r.replace(/\//g, "-")}.png`) }); }
      if (vpName === "desktop" && scheme === "light") for (const r of ["/inbox", "/jobs", "/dispatch", "/finance", "/sales"]) { await page.goto(`/orgs/${r === "/jobs" || r === "/dispatch" ? seed.opsOrgId : seed.scoutOrgId}${r}`); await page.waitForLoadState("networkidle").catch(() => undefined); await page.screenshot({ path: path.join(shots, `desktop-light${r.replace(/\//g, "-")}.png`) }); }
      await ctx.close();
    }
  }
  writeFileSync(path.join(shots, "operations-audit.json"), JSON.stringify({ kind: "LAB measurements on a loopback server; automated checks only; not field performance; not a WCAG claim", rows }, null, 2));
  const bad = rows.filter((x) => x.violations.length || x.overflow || (x.status !== null && x.status >= 500));
  console.log(`AUDIT rows=${rows.length} withProblems=${bad.length}`);
  if (strict) expect(bad.map((x) => `${x.viewport}/${x.scheme}/${x.org}${x.route}: ${x.status} overflow=${x.overflow} ${x.violations.join(" ; ")}`)).toEqual([]);
});
