import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { evidenceDir } from "./evidence-dir";

const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { intelOrgId: string; emptyOrgId: string; scoutOrgId: string; password: string };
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
  // Five canonical classes are the only classification tiles.
  for (const c of ["Hot", "Warm", "Nurture", "New", "Unqualified"]) await expect(page.getByRole("link", { name: new RegExp(`^\\d+\\s*${c}$`) })).toBeVisible();
  // Public storm evidence alone: nothing may be hot.
  await expect(page.getByRole("link", { name: /^0\s*Hot$/ })).toBeVisible();
  await shot("feed-desktop");

  const table = page.locator("table");
  await expect(table.getByText("Fit", { exact: true }).first()).toBeVisible();
  for (const l of ["Intent", "Contact", "Overall"]) await expect(table.getByText(l, { exact: true }).first()).toBeVisible();
  await expect(table.locator("tbody tr")).toHaveCount(25); // page size

  // Pagination
  await expect(page.getByText("Page 1 of 2")).toBeVisible();
  await page.getByRole("link", { name: "Next" }).click();
  await expect(page.getByText("Page 2 of 2")).toBeVisible();
  await expect(table.locator("tbody tr")).toHaveCount(5);
  await shot("feed-page2");

  // Filters: location, contact status, min intent
  await page.goto(`${base}?contact=suppressed`);
  await expect(table.locator("tbody tr")).toHaveCount(1);
  await expect(table.getByText("Do not contact", { exact: true })).toBeVisible();
  await page.goto(`${base}?location=nowhere`);
  await expect(page.getByText("No leads match these filters")).toBeVisible();
  await page.getByRole("link", { name: "Clear filters" }).click();
  await expect(page.getByText("Page 1 of 2")).toBeVisible();
  await page.goto(`${base}?minIntent=99`);
  await expect(page.getByText("No leads match these filters")).toBeVisible();

  // Detail: breakdown with evidence timeline, verification, factors, caution, next action
  await page.goto(`${base}?contact=no_permission`);
  await table.locator("tbody tr a").first().click();
  await expect(page.getByRole("heading", { name: "Intelligence" })).toBeVisible();
  await expect(page.getByText(/Intent evidence timeline \(1\)/)).toBeVisible();
  await expect(page.getByText(/base weight .* freshness .* reliability/)).toBeVisible();
  await expect(page.getByText(/No recorded consent/)).toBeVisible();
  await expect(page.getByText("Recommended next action")).toBeVisible();
  await expect(page.getByText(/not a probability of closing/)).toBeVisible();
  await expect(page.locator("body")).not.toContainText(/roof (is|was) damaged|damaged roof/i);
  await shot("detail");

  // Legacy/demo leads (created without the engine) show NOT evaluated, never an invented class
  await page.goto(`/orgs/${seed.scoutOrgId}/scout`);
  await expect(page.getByText("Run a scan to evaluate.").first()).toBeVisible();
  await expect(page.getByRole("link", { name: /^0\s*Hot$/ })).toBeVisible();

  // Empty state: nothing invented
  await page.goto(`/orgs/${seed.emptyOrgId}/scout`);
  await expect(page.getByText(/Nothing is made up|No leads yet/)).toBeVisible();
  expect(errors).toEqual([]);
});

test("Lead Finder on a phone: cards, no horizontal overflow", async ({ browser }) => {
  test.setTimeout(120_000);
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await signIn(page, "owner@e2e.test");
  await page.goto(`/orgs/${seed.intelOrgId}/scout`);
  await expect(page.getByRole("list", { name: "Leads" })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await page.screenshot({ path: path.join(shots, "feed-mobile.png"), fullPage: true });
  await ctx.close();
});
