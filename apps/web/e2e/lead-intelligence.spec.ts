import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { evidenceDir } from "./evidence-dir";

const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { intelOrgId: string; emptyOrgId: string; scoutOrgId: string; legacyOrgId: string; password: string };
const shots = evidenceDir("lead-intelligence");

async function signIn(page: Page, email: string) {
  for (let attempt = 0; ; attempt++) {
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(seed.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    try { await expect(page).toHaveURL(/\/orgs$/, { timeout: 5000 }); return; } catch (err) { if (attempt >= 4) throw err; await page.waitForTimeout(11_000); }
  }
}

test("Lead Finder shows engine intelligence: classes, scores, filters, pagination, breakdown, no false hot", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "owner@e2e.test");
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const base = `/orgs/${seed.intelOrgId}/scout`;
  const shot = (n: string) => page.screenshot({ path: path.join(shots, `${n}.png`), fullPage: true });

  await page.goto(base);
  await expect(page.getByRole("heading", { level: 1, name: "Live Opportunity Engine" })).toBeVisible();
  await page.goto(`${base}/leads`);
  await expect(page.getByRole("heading", { level: 1, name: "Leads and scores" })).toBeVisible();
  // Five canonical classes are the only classification tiles.
  for (const c of ["Hot", "Warm", "Nurture", "New", "Unqualified"]) await expect(page.getByRole("link", { name: new RegExp(`^\\d+\\s*${c}$`) })).toBeVisible();
  // Public storm evidence alone: nothing may be hot.
  await expect(page.getByRole("link", { name: /^0\s*Hot$/ })).toBeVisible();
  await shot("feed-desktop");

  const list = page.getByRole("list", { name: "Lead list" });
  const rowsOf = () => list.locator(":scope > li");
  await expect(rowsOf()).toHaveCount(25); // page size
  // The four scores are one click away in the side panel, each labelled.
  await rowsOf().first().getByRole("link").click();
  await page.getByText("Scoring detail").click();
  for (const l of ["Fit", "Intent", "Contact", "Overall"]) await expect(page.getByRole("article").getByText(l, { exact: true }).first()).toBeVisible();
  await page.goto(`${base}/leads`);

  // Pagination
  await expect(page.getByText("Page 1 of 2")).toBeVisible();
  await page.getByRole("navigation", { name: "Pagination" }).getByRole("link", { name: "Next" }).click();
  await expect(page.getByText("Page 2 of 2")).toBeVisible();
  await expect(rowsOf()).toHaveCount(5);
  await shot("feed-page2");

  // Filters: location, contact status, min intent
  await page.goto(`${base}/leads?contact=suppressed`);
  await expect(rowsOf()).toHaveCount(1);
  await expect(list.getByText("Do not contact", { exact: true })).toBeVisible();
  await page.goto(`${base}/leads?location=nowhere`);
  await expect(page.getByText("No leads match these filters")).toBeVisible();
  await page.getByRole("link", { name: "Clear filters" }).click();
  await expect(page.getByText("Page 1 of 2")).toBeVisible();
  await page.goto(`${base}/leads?minIntent=99`);
  await expect(page.getByText("No leads match these filters")).toBeVisible();
  // Old addresses with filters still work and keep the filters.
  await page.goto(`${base}?contact=suppressed`);
  await expect(page).toHaveURL(/\/scout\/leads\?contact=suppressed/);
  await expect(rowsOf()).toHaveCount(1);

  // Detail: breakdown with evidence timeline, verification, factors, caution, next action
  await page.goto(`${base}/leads?contact=no_permission`);
  await rowsOf().first().getByRole("link").click();
  await page.getByRole("link", { name: "Open full record" }).click();
  await page.getByText("Evidence and advanced intelligence").click();
  await expect(page.getByRole("heading", { name: "Intelligence" })).toBeVisible();
  await expect(page.getByText(/Intent evidence timeline \(1\)/)).toBeVisible();
  await expect(page.getByText(/base weight .* freshness .* reliability/)).toBeVisible();
  await expect(page.getByText(/No recorded consent/)).toBeVisible();
  await expect(page.getByText("Recommended next action")).toBeVisible();
  await expect(page.getByText(/not a probability of closing/)).toBeVisible();
  await expect(page.locator("body")).not.toContainText(/roof (is|was) damaged|damaged roof/i);
  await shot("detail");

  // Legacy leads (created without the engine) show NOT evaluated, never an invented class. Checked on an org
  // whose leads come only from the legacy scan and whose Lead Engine is off: EVERY row must say so.
  await page.goto(`/orgs/${seed.legacyOrgId}/scout/leads`);
  const notEvaluated = page.getByText(/Not yet evaluated\. Run a scan\./);
  await expect(notEvaluated.first()).toBeVisible();
  const rows = page.locator("ul.divide-y > li").filter({ has: page.locator("a[href*='selected=']") });
  expect(await rows.count()).toBeGreaterThan(0);
  expect(await rows.filter({ hasText: /Not yet evaluated\. Run a scan\./ }).count()).toBe(await rows.count());
  await expect(page.getByText(/^Next: /)).toHaveCount(0);
  // The roofing org's leads were re-scored by a real engine scan during seeding; public storm evidence alone is never Hot.
  await page.goto(`/orgs/${seed.scoutOrgId}/scout/leads`);
  await expect(page.getByRole("link", { name: /^0\s*Hot$/ })).toBeVisible();

  // Empty state: nothing invented
  await page.goto(`/orgs/${seed.emptyOrgId}/scout/leads`);
  await expect(page.getByText(/Nothing is made up|No leads yet/).first()).toBeVisible();
  await page.goto(`/orgs/${seed.emptyOrgId}/scout`); // overview: same honesty, no invented counts
  await expect(page.getByText(/Nothing has been found yet|No leads yet/).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("Lead Finder on a phone: cards, no horizontal overflow", async ({ browser }) => {
  test.setTimeout(120_000);
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await signIn(page, "owner@e2e.test");
  await page.goto(`/orgs/${seed.intelOrgId}/scout/leads`);
  await expect(page.getByRole("list", { name: "Lead list" })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await page.screenshot({ path: path.join(shots, "feed-mobile.png"), fullPage: true });
  await ctx.close();
});
