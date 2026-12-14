import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { evidenceDir } from "./evidence-dir";

/**
 * Phase 5B evidence: native-resolution full-page screenshots of the operational experiences, desktop and phone, light and dark, in populated
 * and empty workspaces. Label-gated (OPS_SHOTS) because it writes evidence, not product assertions. Run once before and once after the redesign
 * on the same seed so the pairs use equivalent data and viewports.
 */
const label = process.env.OPS_SHOTS;
test.skip(!label, "evidence capture: set OPS_SHOTS");
const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { emptyOrgId: string; scoutOrgId: string; opsOrgId: string; password: string };
const shots = evidenceDir(`ops-shots-${label}`);
test.describe.configure({ mode: "serial" });

async function signIn(page: Page, email: string) {
  for (let attempt = 0; ; attempt++) {
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(seed.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    try { await expect(page).toHaveURL(/\/orgs$/, { timeout: 5000 }); return; } catch (err) { if (attempt >= 3) throw err; await page.waitForTimeout(61_000); }
  }
}

type Target = { name: string; org: string; route: string };
const T = (name: string, org: string, route: string): Target => ({ name, org, route });

test("capture operational screens", async ({ browser }) => {
  test.setTimeout(900_000);
  const sc = seed.scoutOrgId, em = seed.emptyOrgId, op = seed.opsOrgId;
  const targets: Target[] = [
    T("customers-populated", op, "/sales"), T("customers-empty", em, "/sales"),
    T("inbox-populated", op, "/inbox"), T("inbox-empty", em, "/inbox"),
    T("finance-populated", op, "/finance"), T("finance-empty", em, "/finance"),
    T("reviews-populated", op, "/reviews"), T("reviews-empty", em, "/reviews"),
    T("settings", sc, "/settings"), T("settings-money", sc, "/settings/money"),
    T("jobs", op, "/jobs"), T("jobs-new", op, "/jobs/new"), T("dispatch", op, "/dispatch"), T("jobs-empty", em, "/jobs"),
  ];
  for (const [vpName, vp] of [["desktop", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }]] as const) {
    for (const scheme of ["light", "dark"] as const) {
      const ctx = await browser.newContext({ viewport: vp, colorScheme: scheme, hasTouch: vpName === "phone", deviceScaleFactor: 1 });
      const page = await ctx.newPage();
      process.stderr.write(`[cap] signing in ${vpName}/${scheme}\n`);
      await signIn(page, "owner@e2e.test");
      process.stderr.write("[cap] signed in\n");
      const extra: Target[] = [];
      await page.goto(`/orgs/${op}/sales`);
      const contact = await page.locator('a[href*="/sales/contacts/"]').first().getAttribute("href", { timeout: 4000 }).catch(() => null);
      if (contact) extra.push(T("customer-profile", op, contact.replace(`/orgs/${op}`, "")));
      await page.goto(`/orgs/${op}/inbox`);
      const conv = await page.locator('a[href*="/inbox/"]').first().getAttribute("href", { timeout: 4000 }).catch(() => null);
      if (conv) extra.push(T("conversation", op, conv.replace(`/orgs/${op}`, "")));
      await page.goto(`/orgs/${op}/jobs`);
      const job = await page.locator('a[href*="/jobs/"]:not([href$="/new"])').first().getAttribute("href", { timeout: 4000 }).catch(() => null);
      if (job && !job.endsWith("/new")) extra.push(T("job-detail", op, job.replace(`/orgs/${op}`, "")));
      for (const t of [...targets, ...extra]) {
        const res = await page.goto(`/orgs/${t.org}${t.route}`, { waitUntil: "load" }).catch(() => null);
        await page.waitForLoadState("networkidle").catch(() => undefined);
        expect(res?.status() ?? 0, `${t.name} ${vpName}/${scheme}`).toBeLessThan(500);
        process.stderr.write(`[cap] ${vpName}/${scheme} ${t.name}\n`);
        await page.screenshot({ path: path.join(shots, `${vpName}-${scheme}-${t.name}.png`), fullPage: true });
      }
      await ctx.close();
    }
  }
});
