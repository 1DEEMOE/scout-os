import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { evidenceDir } from "./evidence-dir";

const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { intelOrgId: string; emptyOrgId: string; scoutOrgId: string; password: string };
const shots = evidenceDir("results");
async function signIn(page: Page, email: string) {
  for (let attempt = 0; ; attempt++) {
    await page.goto("/sign-in"); await page.getByLabel("Email").fill(email); await page.getByLabel("Password").fill(seed.password); await page.getByRole("button", { name: "Sign in" }).click();
    try { await expect(page).toHaveURL(/\/orgs$/, { timeout: 5000 }); return; } catch (err) { if (attempt >= 4) throw err; await page.waitForTimeout(11_000); }
  }
}
async function expectAccessible(page: Page, where: string) {
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(r.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`), `axe on ${where}`).toEqual([]);
}
test.beforeAll(() => { execSync("npx tsx e2e/radar-seed.ts", { cwd: path.resolve(import.meta.dirname, ".."), env: process.env, stdio: "pipe" }); });

test.describe("Results and outcome recording (synthetic seed; proves recording, honesty labels and corrections, not commercial effectiveness)", () => {
  test("record from the opportunity, see honest results, mark a mistake, desktop + mobile, accessible", async ({ page }) => {
    test.setTimeout(180_000);
    await signIn(page, "owner@e2e.test");
    const results = `/orgs/${seed.intelOrgId}/scout/results`;
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.goto(results);
    await expect(page.getByRole("heading", { level: 1, name: "Results" })).toBeVisible();
    await expect(page.getByText("Not measured").first()).toBeVisible();              // costs we cannot measure are never guessed
    await expect(page.getByText("Profit", { exact: true })).toBeVisible();
    await expectAccessible(page, "results (before recording)");

    await page.goto(`/orgs/${seed.intelOrgId}/scout/radar`);
    await page.getByRole("link", { name: /Buckhead Limo Services/ }).click();
    const card = page.getByRole("article");
    await expect(card.getByRole("heading", { name: /Buckhead Limo Services/ })).toBeVisible();
    await card.getByText("Record what happened").click();
    await card.getByLabel("What happened").selectOption("customer_acquired");
    await card.getByRole("button", { name: "Record this" }).click();
    const log = card.getByRole("list", { name: /Recorded for/ });
    await expect(log.getByText("They became a customer")).toBeVisible();
    await card.getByLabel("What happened").selectOption("revenue_collected");
    await card.getByLabel("Amount (US dollars)").fill("1200");
    await card.getByRole("button", { name: "Record this" }).click();
    await expect(log.getByText("I was paid (deposit or full payment): $1,200.00")).toBeVisible();
    await expect(log.getByText(/Entered by hand/).first()).toBeVisible();
    // a refund larger than what was collected is refused in plain words
    await card.getByLabel("What happened").selectOption("refund_issued");
    await card.getByLabel("Amount (US dollars)").fill("5000"); await card.getByLabel("Short note (required)").fill("test");
    await card.getByRole("button", { name: "Record this" }).click();
    await expect(card.getByText("A refund cannot be more than the net amount collected so far")).toBeVisible();
    await page.screenshot({ path: path.join(shots, "outcome-recording-desktop.png"), fullPage: false });

    await page.goto(results);
    await expect(page.getByText("$1,200").first()).toBeVisible();
    // One label for one idea: the lifetime block and the period block both say it, so match the first (the lifetime block).
    await expect(page.getByText("No Nodwright link recorded", { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/not incremental revenue/)).toBeVisible();
    await expect(page.getByText("Not shown").first()).toBeVisible();                 // no ROI or profit from incomplete cost data
    await expectAccessible(page, "results (with outcomes)");
    await page.screenshot({ path: path.join(shots, "results-desktop.png"), fullPage: true });

    // mark the payment as a mistake: it stays visible, struck through, and stops counting
    await page.goto(`/orgs/${seed.intelOrgId}/scout/radar`);
    await page.getByRole("link", { name: /Buckhead Limo Services/ }).click();
    const again = page.getByRole("article");
    await expect(again.getByRole("heading", { name: /Buckhead Limo Services/ })).toBeVisible();
    await again.getByText(/Record what happened/).click();
    await again.getByRole("list", { name: /Recorded for/ }).getByRole("listitem").filter({ hasText: "I was paid" }).getByRole("button", { name: "Mark as a mistake" }).click();
    await again.getByLabel("Why is this a mistake").fill("typed the wrong job");
    await again.getByRole("button", { name: "Confirm" }).click();
    await expect(again.getByText(/Marked as a mistake/).first()).toBeVisible();
    await page.goto(results);
    await expect(page.getByText("Collected", { exact: true }).locator("xpath=following-sibling::dd")).toHaveText("$0.00");

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(results);
    await expect(page.getByRole("heading", { level: 2, name: "From finding a business to getting paid" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    await page.screenshot({ path: path.join(shots, "results-mobile.png"), fullPage: true });
    await expectAccessible(page, "results (mobile)");
  });
});
