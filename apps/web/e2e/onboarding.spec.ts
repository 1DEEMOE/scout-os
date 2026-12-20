import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { evidenceDir } from "./evidence-dir";

const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { password: string };
const shots = evidenceDir("onboarding");

async function signIn(page: Page, email: string) {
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

test("one guided setup: name the business → pick the type → land on Today with one next step", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "owner@e2e.test");

  const t0 = Date.now();
  await page.goto("/orgs");
  const name = `Plug Play Roof ${Date.now()}`;
  await page.getByLabel("Workspace name").fill(name);
  await page.getByRole("button", { name: "Create" }).click();
  // Straight into the short welcome steps, not the long checklist.
  await expect(page).toHaveURL(/\/orgs\/[^/]+\/welcome/, { timeout: 15_000 });
  const orgId = page.url().match(/orgs\/([^/?]+)/)![1]!;
  await expect(page.getByText("Step 1 of 2")).toBeVisible();
  await expect(page.getByLabel("Business name")).toHaveValue(name);
  // Self-serve: nothing preselected, a short list first, and no "operator" wording.
  await expect(page.getByRole("radio", { checked: true })).toHaveCount(0);
  await expect(page.getByText(/operator/i)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /See all \d+ business types/ })).toBeVisible();
  await page.screenshot({ path: path.join(shots, "01-business.png"), fullPage: true });

  // Continue without a pick explains itself instead of failing silently.
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.locator('[role="alert"]:not(#__next-route-announcer__)')).toContainText("Pick the type of business");

  await page.getByRole("radio", { name: /Roofing/ }).check();
  await page.getByLabel(/Service-area ZIP/).fill("75201");
  await page.getByRole("button", { name: "Continue" }).click();
  // No email step on a server that can't connect email.
  await expect(page.getByRole("heading", { name: "What should Nodwright watch?" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Step 2 of 2")).toBeVisible();
  await page.screenshot({ path: path.join(shots, "02-watch.png"), fullPage: true });

  await page.getByRole("button", { name: "Finish and see my briefing" }).click();
  await expect(page).toHaveURL(/\/orgs\/[^/]+\?welcome=1/, { timeout: 60_000 });
  await expect(page.getByRole("heading", { level: 1, name: "Command Center" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Getting started" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Setup progress" })).toHaveCount(0);
  await page.screenshot({ path: path.join(shots, "03-today.png"), fullPage: true });

  // The old long checklist is still there for CSV import and invites, on request only.
  await page.goto(`/orgs/${orgId}/setup?advanced=1&step=checklist`);
  await expect(page.getByRole("heading", { name: "Set up Nodwright" })).toBeVisible();

  const elapsedMs = Date.now() - t0;
  writeFileSync(path.join(shots, "wizard-timing.json"), JSON.stringify({ elapsedMs, elapsedSec: Math.round(elapsedMs / 1000), under15Min: elapsedMs < 15 * 60_000 }, null, 2));
  expect(elapsedMs).toBeLessThan(15 * 60_000);
});

test("an unfinished setup opened from the old address goes to the short steps", async ({ page }) => {
  await signIn(page, "owner@e2e.test");
  await page.goto("/orgs");
  await page.getByLabel("Workspace name").fill(`Redirect Check ${Date.now()}`);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page).toHaveURL(/\/welcome/, { timeout: 15_000 });
  const orgId = page.url().match(/orgs\/([^/?]+)/)![1]!;
  await page.goto(`/orgs/${orgId}/setup`);
  await expect(page).toHaveURL(new RegExp(`/orgs/${orgId}/welcome`));
  await page.goto(`/orgs/${orgId}`);
  await expect(page.getByRole("region", { name: "Setup progress" })).toContainText("0 of 2 done");
});
