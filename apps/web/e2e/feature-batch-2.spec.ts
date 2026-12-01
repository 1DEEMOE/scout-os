import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { orgId: string; password: string };

async function signIn(page: Page) {
  for (let attempt = 0; ; attempt++) {
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill("owner@e2e.test");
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

test("pricing comparison stays unverified and a workspace can turn a flag on", async ({ page }) => {
  test.setTimeout(120_000);
  const res = await page.goto("/pricing");
  expect(res?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1, name: "Plans" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "Jobber" })).toBeVisible();
  await expect(page.getByText("Not verified").first()).toBeVisible();

  await signIn(page);
  await page.goto(`/orgs/${seed.orgId}/settings`);
  const row = page.locator("li").filter({ hasText: "Payment fraud checks" });
  await row.getByRole("button", { name: "Turn on" }).click();
  await expect(row.getByText("On", { exact: true })).toBeVisible();
  await page.goto(`/orgs/${seed.orgId}/weather`);
  await expect(page.getByRole("heading", { level: 1, name: "Weather drafts" })).toBeVisible();
  await page.goto(`/orgs/${seed.orgId}/reports`);
  await expect(page.getByRole("heading", { level: 1, name: "Monthly report" })).toBeVisible();
});
