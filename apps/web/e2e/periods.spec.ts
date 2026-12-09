import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

/**
 * Reporting periods on Results, with the synthetic finance fixture. Assertions are clock-independent on purpose: boundary and DST
 * correctness is proven by the pure tests in packages/core/test/period-report.test.ts with a fixed "now"; here we prove the wiring.
 */
const root = path.resolve(import.meta.dirname, "..");
const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { scoutOrgId: string; password: string };
const env = { ...process.env, DATABASE_URL: process.env.E2E_DATABASE_URL ?? "postgres://app_user:app_dev_pw@localhost:5432/wos_e2e" };
const run = (file: string, ...args: string[]) => execFileSync("npx", ["tsx", `e2e/${file}`, ...args], { cwd: root, env, stdio: "pipe" });

async function signIn(page: Page) {
  for (let attempt = 0; ; attempt++) {
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill("owner@e2e.test");
    await page.getByLabel("Password").fill(seed.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    try { await expect(page).toHaveURL(/\/orgs$/, { timeout: 5000 }); return; } catch (err) { if (attempt >= 4) throw err; await page.waitForTimeout(11_000); }
  }
}

test.beforeAll(() => { run("radar-seed.ts"); run("finance-fixture.ts", "--cleanup"); run("finance-fixture.ts"); });
test.afterAll(() => { run("finance-fixture.ts", "--cleanup"); });

test("every period is a real link, all history is the default, and unknown periods fall back safely", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page);
  const base = `/orgs/${seed.scoutOrgId}/scout/results`;
  await page.goto(base);
  const nav = page.getByRole("navigation", { name: "Reporting period" });
  await expect(nav.getByRole("link")).toHaveCount(8);
  await expect(nav.locator("[aria-current]")).toHaveText("All recorded history");
  // All history keeps the established total from the fixture: 987,654,321 + 480,000 + 25,000 − 7,650 cents.
  const section = page.locator("#periods");
  await expect(section).toContainText("$9,881,516.71");
  for (const key of ["today", "last7", "last30", "month", "prev_month", "quarter", "ytd"]) {
    await page.goto(`${base}?period=${key}`);
    await expect(nav.locator("[aria-current]")).toHaveCount(1);
    await expect(section).toContainText("Time zone:");
  }
  await page.goto(`${base}?period=not-a-period`);
  await expect(nav.locator("[aria-current]")).toHaveText("All recorded history");
});

test("period section is keyboard reachable and has no axe violations", async ({ page }) => {
  await signIn(page);
  await page.goto(`/orgs/${seed.scoutOrgId}/scout/results?period=ytd`);
  const link = page.getByRole("navigation", { name: "Reporting period" }).getByRole("link", { name: "Last 30 days" });
  await link.focus();
  await expect(link).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/period=last30/);
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).include("#periods").analyze();
  expect(r.violations).toEqual([]);
});

test("Command Center, Results and the all-history period agree on the same lifetime figure", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const fixture = "$9,881,516.71";   // 987,654,321 + 480,000 + 25,000 − 7,650 cents; the corrected $900 payment is excluded
  await page.goto(`/orgs/${seed.scoutOrgId}`);
  await expect(page.locator("body")).toContainText("Collected, net of refunds");
  await expect(page.locator("body")).toContainText(fixture);
  await page.goto(`/orgs/${seed.scoutOrgId}/scout/results`);
  await expect(page.getByText("Net collected, as recorded")).toBeVisible();
  await expect(page.locator("main")).toContainText(fixture);
  await expect(page.locator("#periods")).toContainText(fixture);       // period = all history is the same number
  // A lifetime figure is never presented as a period figure: the period view states what it covers.
  await expect(page.locator("#periods")).toContainText("Everything recorded so far");
});

for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
  test(`every period has no axe violations and no horizontal overflow at ${viewport.width}px`, async ({ page }) => {
    test.setTimeout(300_000);
    await page.setViewportSize(viewport);
    await signIn(page);
    for (const key of ["today", "last7", "last30", "month", "prev_month", "quarter", "ytd", "all"]) {
      await page.goto(`/orgs/${seed.scoutOrgId}/scout/results?period=${key}`);
      await page.locator("#periods details summary").click();           // open the definitions so they are checked too
      const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).include("#periods").analyze();
      expect(r.violations, `${key} @${viewport.width}`).toEqual([]);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `${key} @${viewport.width} horizontal overflow`).toBeLessThanOrEqual(0);
    }
  });
}
