import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { evidenceDir } from "./evidence-dir";

const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { intelOrgId: string; emptyOrgId: string; scoutOrgId: string; password: string };
const shots = evidenceDir("radar");

async function signIn(page: Page, email: string) {
  for (let attempt = 0; ; attempt++) {
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(seed.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    try { await expect(page).toHaveURL(/\/orgs$/, { timeout: 5000 }); return; } catch (err) { if (attempt >= 4) throw err; await page.waitForTimeout(11_000); }
  }
}
async function expectAccessible(page: Page, where: string) {
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(r.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`), `axe on ${where}`).toEqual([]);
}

test.beforeAll(() => { execSync("npx tsx e2e/radar-seed.ts", { cwd: path.resolve(import.meta.dirname, ".."), env: process.env, stdio: "pipe" }); });

test.describe("Live Opportunity Radar (synthetic seed data; proves the page reports stored state honestly, not real-data quality)", () => {
  test("results: plain-English cards, evidence, honest contact/interest/research, owner actions persist, desktop + mobile, accessible", async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = []; page.on("pageerror", (e) => errors.push(e.message));
    await signIn(page, "owner@e2e.test");
    const url = `/orgs/${seed.intelOrgId}/scout/radar`;
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.goto(url);
    await expect(page.getByRole("heading", { level: 1, name: "Live Opportunity Radar" })).toBeVisible();
    await expect(page.getByText("Found 5 businesses that match your plan")).toBeVisible();   // 6 listed, 1 dismissed is hidden, bakery never matches: 5 accepted in the last scan
    await expect(page.getByText("1 new since the previous scan.")).toBeVisible();
    await expect(page.getByText("Buckhead Limo Services (synthetic)")).toBeVisible();
    await expect(page.getByText("Fulton Car Rental (synthetic)")).toHaveCount(0);           // dismissed: hidden
    await expect(page.getByText("Sweet Corner Bakery")).toHaveCount(0);                      // not a target type: never shown
    await expect(page.getByText("No signs of interest").first()).toBeVisible();
    await expect(page.getByText("1 hidden (marked not relevant)")).toBeVisible();   // headline counts the scan; the page says why fewer are shown
    expect(await page.locator("body").innerText()).not.toMatch(/taxi_service|car_dealer|matched by primary/);
    // nothing may claim consent, intent or outreach
    const body = await page.locator("main, body").first().innerText();
    expect(body).not.toMatch(/hot lead|ready to buy|buying signal|(?<!not )authorized to contact|message sent|live scan|scanning\.\.\./i);
    await expect(page.getByText("Not authorized. No permission is recorded.").first()).toBeVisible();   // permission status is visible on every card, not hidden in a fold
    await expect(page.getByText("Suggested next step:").first()).toBeVisible();
    const metro = page.getByRole("listitem").filter({ hasText: "Metro Auto Sales (synthetic)" }); const peach = page.getByRole("listitem").filter({ hasText: "Peachtree Cab Co (synthetic)" });
    await expect(metro.getByText("Research is complete.")).toBeVisible(); await expect(metro.getByText("A source says they are looking for this service")).toBeVisible(); await expect(metro.getByText("Could be relevant, not confirmed")).toBeVisible();
    await expect(metro.getByText("The business's own claim").first()).toBeVisible(); await expect(metro.getByText("Contact details found")).toBeVisible();
    await expect(peach.getByText("Be careful with this one")).toBeVisible(); await expect(peach.getByText("closed, moved or changed hands").first()).toBeVisible(); await expect(peach.getByText("Research found only part of the picture", { exact: false }).first()).toBeVisible();
    await expect(page.getByRole("listitem").filter({ hasText: "Buckhead Limo Services (synthetic)" }).getByText("Research is waiting to start.")).toBeVisible();
    await page.getByText("Evidence and what we do not know").first().click();
    await expect(page.getByText("Still unknown:").first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Start a scan" })).toBeDisabled();         // honest: no hosted data connection yet
    await expectAccessible(page, "radar desktop");
    await page.screenshot({ path: path.join(shots, "radar-results-desktop.png"), fullPage: true });

    // owner action persists through a reload, and changes what is offered
    const card = page.getByRole("listitem").filter({ hasText: "Metro Auto Sales (synthetic)" });
    await card.getByRole("button", { name: "Save" }).click();
    await expect(card.getByText("Saved", { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("listitem").filter({ hasText: "Metro Auto Sales (synthetic)" }).getByText("Saved", { exact: true })).toBeVisible();
    await page.getByRole("listitem").filter({ hasText: "Midtown Courier Group (synthetic)" }).getByRole("button", { name: "Research this business" }).click();
    await expect(page.getByRole("listitem").filter({ hasText: "Midtown Courier Group (synthetic)" }).getByText("Research is waiting to start.")).toBeAttached();
    await page.getByRole("listitem").filter({ hasText: "Midtown Courier Group (synthetic)" }).getByRole("button", { name: "Not relevant" }).click();
    await expect(page.getByText("Midtown Courier Group (synthetic)")).toHaveCount(0);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(url);
    await expect(page.getByRole("heading", { level: 1, name: "Live Opportunity Radar" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "no horizontal scrolling on a phone").toBe(true);
    await expectAccessible(page, "radar mobile");
    await page.screenshot({ path: path.join(shots, "radar-results-mobile.png"), fullPage: true });
    expect(errors).toEqual([]);
  });

  test("latest scan failed: the failure is stated, earlier results stay visible and dated", async ({ page }) => {
    test.setTimeout(120_000);
    await signIn(page, "owner@e2e.test");
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.goto(`/orgs/${seed.scoutOrgId}/scout/radar`);
    await expect(page.getByText("The latest scan failed. Showing results from the last successful scan.")).toBeVisible();
    await expect(page.getByText("The data source could not be reached.")).toBeVisible();
    await expect(page.getByText("Peachtree Cab Co (synthetic)")).toBeVisible();
    await expectAccessible(page, "radar failed");
    await page.screenshot({ path: path.join(shots, "radar-failed-after-results-desktop.png"), fullPage: true });
  });

  test("no scan yet: an honest empty state, no invented activity; mobile", async ({ page }) => {
    test.setTimeout(120_000);
    await signIn(page, "owner@e2e.test");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/orgs/${seed.emptyOrgId}/scout/radar`);
    await expect(page.getByText("No scan has been run yet").first()).toBeVisible();
    await expect(page.getByRole("list", { name: "Businesses found" })).toHaveCount(0);
    await expect(page.getByText("nothing is being watched between scans")).toBeVisible();
    await expectAccessible(page, "radar empty");
    await page.screenshot({ path: path.join(shots, "radar-empty-mobile.png"), fullPage: true });
  });

  test("a viewer gets the same 404 as the rest of Lead Finder (existing policy), not a partial page", async ({ page }) => {
    test.setTimeout(120_000);
    await signIn(page, "viewer@e2e.test");
    await page.goto(`/orgs/${seed.scoutOrgId}/scout/radar`);
    await expect(page.getByRole("heading", { name: "This page could not be found." })).toBeVisible();
  });
});
