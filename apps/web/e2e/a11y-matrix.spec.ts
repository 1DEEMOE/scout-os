import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { evidenceDir } from "./evidence-dir";

/**
 * Automated accessibility coverage: axe-core, tags wcag2a, wcag2aa, wcag21a, wcag21aa, wcag22aa, on populated, empty, restricted and loading states,
 * both themes, desktop and phone. Zero violations is required of this matrix. It is NOT a conformance claim: automated rules cover only part of WCAG,
 * and the manual keyboard and screen-reader procedures (docs/apex/41-batch-g-accessibility.md) are separate. The rules that ran are written to the report.
 */
const root = path.resolve(import.meta.dirname, "..");
const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { scoutOrgId: string; intelOrgId: string; emptyOrgId: string; password: string };
const env = { ...process.env, DATABASE_URL: process.env.E2E_DATABASE_URL ?? "postgres://app_user:app_dev_pw@localhost:5432/wos_e2e" };
const run = (file: string, ...args: string[]) => execFileSync("npx", ["tsx", `e2e/${file}`, ...args], { cwd: root, env, stdio: "pipe" });
const out = evidenceDir("a11y-matrix");
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const OWNER: [string, string, string][] = [
  ["command-center", seed.intelOrgId, ""], ["lead-finder", seed.intelOrgId, "/scout"], ["opportunities", seed.intelOrgId, "/scout/leads"], ["radar", seed.intelOrgId, "/scout/radar"],
  ["autopilot", seed.intelOrgId, "/scout/autopilot"], ["approvals", seed.intelOrgId, "/approvals"], ["results-all", seed.scoutOrgId, "/scout/results"], ["results-month", seed.scoutOrgId, "/scout/results?period=month"],
  ["finance", seed.scoutOrgId, "/finance"], ["billing", seed.scoutOrgId, "/billing"], ["settings", seed.scoutOrgId, "/settings"],
  ["empty-command-center", seed.emptyOrgId, ""], ["empty-radar", seed.emptyOrgId, "/scout/radar"], ["empty-results", seed.emptyOrgId, "/scout/results"], ["empty-autopilot", seed.emptyOrgId, "/scout/autopilot"],
];
const VIEWER: [string, string, string][] = [["restricted-command-center", seed.scoutOrgId, ""], ["restricted-results", seed.scoutOrgId, "/scout/results"], ["restricted-autopilot", seed.scoutOrgId, "/scout/autopilot"]];

async function signIn(page: Page, email: string) {
  for (let attempt = 0; ; attempt++) {
    await page.goto("/sign-in"); await page.getByLabel("Email").fill(email); await page.getByLabel("Password").fill(seed.password); await page.getByRole("button", { name: "Sign in" }).click();
    try { await expect(page).toHaveURL(/\/orgs$/, { timeout: 5000 }); return; } catch (err) { if (attempt >= 5) throw err; await page.waitForTimeout(11_000); }
  }
}
test.beforeAll(() => { run("radar-seed.ts"); run("finance-fixture.ts", "--cleanup"); run("finance-fixture.ts"); mkdirSync(out, { recursive: true }); });
test.afterAll(() => { run("finance-fixture.ts", "--cleanup"); });

test("axe on every primary experience: populated, empty, restricted and loading; light and dark; desktop and phone", async ({ browser }) => {
  test.setTimeout(900_000);
  const rows: { theme: string; vp: string; page: string; violations: { id: string; impact: string | null | undefined; nodes: number; target: string }[]; rulesRun: number }[] = [];
  let ruleIds = new Set<string>();
  for (const theme of ["dark", "light"] as const) for (const [vp, size] of [["desktop", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }]] as const) {
    for (const [email, set] of [["owner@e2e.test", OWNER], ["viewer@e2e.test", VIEWER]] as const) {
      const ctx = await browser.newContext({ viewport: size, colorScheme: theme }); const page = await ctx.newPage(); await signIn(page, email);
      for (const [name, org, p] of set) {
        await page.goto(`/orgs/${org}${p}`, { waitUntil: "networkidle" });
        const r = await new AxeBuilder({ page }).withTags(TAGS).analyze();
        ruleIds = new Set([...ruleIds, ...r.passes.map((x) => x.id), ...r.violations.map((x) => x.id), ...r.incomplete.map((x) => x.id)]);
        rows.push({ theme, vp, page: name, rulesRun: r.passes.length + r.violations.length, violations: r.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length, target: String(v.nodes[0]?.target ?? "") })) });
      }
      if (email.startsWith("owner")) {
        // loading state: hold the server response of a client-side navigation and check the placeholder the person sees
        await page.goto(`/orgs/${seed.intelOrgId}/scout`, { waitUntil: "networkidle" });
        let release: () => void = () => {}; const gate = new Promise<void>((r) => { release = r; });
        await page.route(/\/scout\/results(\?|$)/, async (route) => { if (route.request().headers()["rsc"]) await gate; await route.continue(); });
        const link = page.locator(`a[href$="/scout/results"]:visible`).first();
        if (await link.count()) { await link.click({ timeout: 10_000 }).catch(() => undefined); await page.waitForTimeout(700);
          const r = await new AxeBuilder({ page }).withTags(TAGS).analyze();
          rows.push({ theme, vp, page: "loading-results", rulesRun: r.passes.length + r.violations.length, violations: r.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length, target: String(v.nodes[0]?.target ?? "") })) }); }
        release(); await page.unroute(/\/scout\/results(\?|$)/).catch(() => undefined);
      }
      await ctx.close();
    }
  }
  writeFileSync(path.join(out, "matrix.json"), JSON.stringify({ when: new Date().toISOString(), tags: TAGS, rulesSeen: [...ruleIds].sort(), pages: rows.length, rows }, null, 1));
  const bad = rows.filter((r) => r.violations.length);
  expect(bad.map((r) => `${r.theme}/${r.vp}/${r.page}: ${r.violations.map((v) => `${v.id}(${v.impact}) ${v.target}`).join("; ")}`)).toEqual([]);
});
