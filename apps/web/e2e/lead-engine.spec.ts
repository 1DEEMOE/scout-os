import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { evidenceDir } from "./evidence-dir";

const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { orgId: string; scoutOrgId: string; password: string };
const shots = evidenceDir("lead-engine");

async function signIn(page: Page, email: string) {
  // Sign-in is rate limited per IP: retry after the window.
  for (let attempt = 0; ; attempt++) {
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(seed.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    try {
      await expect(page).toHaveURL(/\/orgs$/, { timeout: 5000 });
      return;
    } catch (err) {
      if (attempt >= 4) throw err;
      await page.waitForTimeout(11_000);
    }
  }
}

test("Territory map: demand cells from DEMO signals, campaign with route list, no forecasts", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, "owner@e2e.test");
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const base = `/orgs/${seed.scoutOrgId}`;

  await page.goto(`${base}/scout/territory`);
  await expect(page.getByRole("heading", { level: 1, name: "Territory map" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Demand now" })).toBeVisible();
  // The demand number is a pressure index, never a prediction.
  await expect(page.getByText("Signal pressure × season × open leads. Not a forecast.")).toBeVisible();

  // Demo storm signals + demo prospects produce at least one county cell.
  const cells = page.locator("button[aria-pressed]");
  await expect(cells.first()).toBeVisible({ timeout: 15_000 });
  await expect(cells.first()).toContainText(/leads · \d+ signals/);

  // Pick the hottest cell and turn it into a campaign.
  await cells.first().click();
  await page.getByPlaceholder("Campaign name").fill("December hail follow-up");
  await page.getByRole("button", { name: /Create campaign \(1 cell\)/ }).click();
  await expect(page.getByText("December hail follow-up")).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: path.join(shots, "territory-campaign.png"), fullPage: true });

  // The campaign opens a route list of real stops, best score first.
  await page.getByRole("button", { name: "Route list" }).click();
  await expect(page.getByRole("heading", { name: "Route: December hail follow-up" })).toBeVisible();
  // Scope to the route list: the sidebar also contains an ordered list (workspace switcher).
  const stop = page.locator("ol.divide-y li").first();
  await expect(stop).toBeVisible();
  await expect(stop).toContainText(/\/100/);
  await page.screenshot({ path: path.join(shots, "territory-route.png"), fullPage: true });

  // No predictive claims anywhere on the page ("Not a forecast." stays).
  await expect(page.locator("body")).not.toContainText(/predicted revenue|forecasted|guaranteed leads/i);

  // The bookkeeping org (flags off — the default) gets direction, not data.
  await page.goto(`/orgs/${seed.orgId}/scout/territory`);
  // Under the pinned e2e catalog Starter has no Lead Finder: the plan gate answers first, and shows no cells.
  await expect(page.getByText("It isn't included in the Starter plan. It's part of Pro and Enterprise.")).toBeVisible();
  await expect(page.locator("button[aria-pressed]")).toHaveCount(0);

  expect(errors).toEqual([]);
});

test("Lead Engine onboarding: pick a pack, switch sources, first scan in four steps", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, "owner@e2e.test");
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  await page.goto(`/orgs/${seed.scoutOrgId}/scout/onboarding`);
  await expect(page.getByRole("heading", { level: 1, name: "Lead Engine setup" })).toBeVisible();

  // Step 1: every industry pack is a card; each one states what it cannot say.
  await expect(page.getByRole("button", { name: /Roofing & storm repair/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /HVAC/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Pest control/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Solar installation/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Any local service/ })).toBeVisible();
  await page.getByRole("button", { name: /Roofing & storm repair/ }).click();
  await expect(page.getByText(/What this pack can't say:/)).toBeVisible();
  await page.screenshot({ path: path.join(shots, "onboarding-1-industry.png"), fullPage: true });
  await page.getByRole("button", { name: "Continue" }).click();

  // Step 2: sources carry their limits; an unconfigured source says what it needs.
  await expect(page.getByText("Which signals should we watch?")).toBeVisible();
  await expect(page.getByText(/Building permits/)).toBeVisible();
  await expect(page.getByText(/needs setup/).first()).toBeVisible();
  await page.screenshot({ path: path.join(shots, "onboarding-2-sources.png"), fullPage: true });
  await page.getByRole("button", { name: "Continue" }).click();

  // Step 3: the season curve is shown, not hidden.
  await expect(page.getByText("Does your trade have seasons?")).toBeVisible();
  await expect(page.getByText(/Roofing & storm repair: .*\(Jan–Dec\)/)).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();

  // Step 4: save and scan (MOCK mode: sources return nothing, the scan still runs).
  await expect(page.getByText(/Pack: Roofing & storm repair/)).toBeVisible();
  await page.getByRole("button", { name: "Save setup and scan now" }).click();
  await expect(page.getByText(/Scan complete:/)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/prospects examined/)).toBeVisible();
  await page.screenshot({ path: path.join(shots, "onboarding-4-scan.png"), fullPage: true });

  expect(errors).toEqual([]);
});
