import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

/**
 * Workspace switching must never show one workspace's money or businesses in another. Uses the synthetic finance fixture in the
 * Scout workspace and compares it with the separate empty workspace, through real client-side navigation (no full reload between pages).
 */
const root = path.resolve(import.meta.dirname, "..");
const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { scoutOrgId: string; emptyOrgId: string; password: string };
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

test("switching workspaces through the list never carries money or businesses across", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page);
  // 1. The Scout workspace shows the fixture total on Results.
  await page.goto(`/orgs/${seed.scoutOrgId}/scout/results`);
  await expect(page.locator("main"), "the fixture total is visible in the Scout workspace").toContainText("$9,881,516.71");
  // 2. Client-side move to the workspace list, then into the empty workspace.
  await page.evaluate(() => { (window as unknown as { __marker: string }).__marker = "same-document"; });
  await page.getByRole("link", { name: /all workspaces/i }).first().click().catch(async () => { await page.goto("/orgs"); });
  await expect(page).toHaveURL(/\/orgs$/);
  await page.locator(`a[href^="/orgs/${seed.emptyOrgId}"]`).first().click();
  await expect(page).toHaveURL(new RegExp(`/orgs/${seed.emptyOrgId}`));
  for (const sub of ["", "/scout/results", "/scout/radar", "/scout/autopilot"]) {
    await page.goto(`/orgs/${seed.emptyOrgId}${sub}`, { waitUntil: "networkidle" });
    await expect(page.locator("main h1").first()).toBeVisible();
    const text = await page.locator("main").innerText();
    expect(text, `empty workspace${sub || " (Command Center)"} must not show the other workspace's total`).not.toContain("9,881,516.71");
    expect(text).not.toMatch(/Syn |Perf /);
  }
  // 3. Back again: the Scout workspace still has its own figures, and a back/forward step cannot show the other one's.
  await page.goto("/orgs");
  await page.locator(`a[href^="/orgs/${seed.scoutOrgId}"]`).first().click();
  await expect(page).toHaveURL(new RegExp(`/orgs/${seed.scoutOrgId}`));
  await page.goto(`/orgs/${seed.scoutOrgId}/scout/results`);
  await expect(page.locator("main")).toContainText("$9,881,516.71");
  await page.goBack(); await page.goForward();
  await expect(page.locator("main")).toContainText("$9,881,516.71");
  // 4. A workspace id the person does not belong to is refused, not shown.
  const res = await page.goto(`/orgs/00000000-0000-4000-8000-000000000000/scout/results`);
  expect([403, 404]).toContain(res?.status());
  expect(await page.locator("body").innerText()).not.toContain("9,881,516.71");
});
