import { expect, test, type Page } from "@playwright/test";

/**
 * The deployment as it is today: no AI key (model status "none"), no mailer, verification off.
 * Runs against the extra web server on 3103 (playwright.config.ts `noAiEnv`), which also has a
 * fake Gmail client id (so the optional "Connect your email" step shows) and a support contact.
 * Synthetic @e2e.test addresses only. Nothing here talks to Google or sends email.
 */
const BASE = `http://localhost:${process.env.E2E_NOAI_PORT ?? "3103"}`;
const PW = "synthetic passphrase 42";
const unique = (tag: string) => `${tag}-${Date.now()}-${Math.floor(Math.random() * 1e4)}@e2e.test`;

async function signUp(page: Page, email: string, name = "Ada Tester") {
  for (let attempt = 0; ; attempt++) {
    await page.goto(`${BASE}/sign-up`);
    await page.getByLabel("Name").fill(name);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(PW);
    await page.getByRole("button", { name: "Create account" }).click();
    try {
      await expect(page).toHaveURL(/\/orgs$/, { timeout: 12_000 });
      return;
    } catch (err) {
      if (attempt >= 4) throw err;
      await page.waitForTimeout(11_000);
    }
  }
}

async function quickSetup(page: Page, business: string) {
  await page.getByLabel("Business name").fill(business);
  await page.getByRole("button", { name: "Create my workspace" }).click();
  await expect(page).toHaveURL(/\/orgs\/[0-9a-f-]+\?welcome=1/, { timeout: 30_000 });
  return page.url().match(/orgs\/([0-9a-f-]+)/)![1]!;
}

test.describe("no AI key (production's setting)", () => {
  test("the first next step is a customer, the composer says it is off, and a new deal is not an agent 'fact'", async ({ page }) => {
    test.setTimeout(150_000);
    await signUp(page, unique("aioff"));
    const orgId = await quickSetup(page, "Quiet Roofing (synthetic)");

    const card = page.getByRole("region", { name: "Getting started" });
    await expect(card).toBeVisible();
    // It must not send people to a composer that is switched off.
    await expect(card).toContainText("add your first customer");
    await expect(card).not.toContainText("ask Nodwright for something");
    await expect(card).not.toContainText("Type a request below");
    await expect(page.getByLabel("Ask Nodwright to do something")).toBeDisabled();
    await expect(page.getByText("ANTHROPIC_API_KEY")).toHaveCount(0);
    await expect(page.getByText("Development build")).toHaveCount(0);
    await expect(page.getByText(/^Pilot numbers$/)).toHaveCount(0);
    await expect(page).toHaveTitle(/Today/);

    // The customer link reads like adding a customer, not a Sales/Deal screen.
    await card.getByRole("link", { name: "Add your first customer" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Add your first customer" })).toBeVisible();
    await page.getByLabel("Customer or job name").fill("Chen roof replacement (synthetic)");
    await page.getByRole("button", { name: "Save customer" }).click();
    await expect(page).toHaveURL(new RegExp(`/orgs/${orgId}/sales/deals/`), { timeout: 20_000 });

    // The deal record is business data. It is not a remembered fact, and Forget has nothing to delete.
    await page.goto(`${BASE}/orgs/${orgId}/agents`);
    await expect(page.getByRole("heading", { name: "What your agents know" })).toBeVisible();
    await expect(page.getByText("Nothing saved yet. Add a fact below.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Forget" })).toHaveCount(0);
    await expect(page.getByText(/"tenantId"|ownerUserId/)).toHaveCount(0);
    await page.goto(`${BASE}/orgs/${orgId}/memory`);
    await expect(page.getByText(/Remembered by [A-Za-z0-9_-]{16,}/)).toHaveCount(0);
    // And the deal is still there.
    await page.goto(`${BASE}/orgs/${orgId}/sales`);
    await expect(page.getByText("Chen roof replacement (synthetic)").first()).toBeVisible();
  });

  test("a person-written fact still shows with its author, and Forget removes only that", async ({ page }) => {
    test.setTimeout(150_000);
    await signUp(page, unique("aioff-fact"), "Ada Tester");
    const orgId = await quickSetup(page, "Fact Plumbing (synthetic)");
    await page.goto(`${BASE}/orgs/${orgId}/agents`);
    await page.getByPlaceholder(/We invoice on the 1st/).fill("We close on Sundays (synthetic)");
    await page.getByRole("button", { name: "Save fact" }).click();
    await expect(page.getByText("We close on Sundays (synthetic)")).toBeVisible();
    await page.goto(`${BASE}/orgs/${orgId}/memory`);
    await expect(page.getByText("We close on Sundays (synthetic)")).toBeVisible();
    await expect(page.getByText(/Added by you/)).toBeVisible();
    await page.goto(`${BASE}/orgs/${orgId}/agents`);
    page.once("dialog", (d) => void d.accept());
    await page.getByRole("button", { name: "Forget" }).click();
    await expect(page.getByText("We close on Sundays (synthetic)")).toHaveCount(0);
  });

  test("on a phone the composer is on the first screen and nothing scrolls sideways", async ({ browser }) => {
    test.setTimeout(150_000);
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    await signUp(page, unique("aioff-m"));
    await quickSetup(page, "Phone Roofing (synthetic)");
    const box = await page.getByLabel("Ask Nodwright to do something").boundingBox();
    expect(box, "composer is rendered").not.toBeNull();
    // The bottom tab bar covers about 60px, so the composer must clear that too.
    expect(box!.y, "composer top is above the fold").toBeLessThan(844 - 60);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await context.close();
  });

  test("a second workspace offers the optional email step, and Skip carries on", async ({ page }) => {
    test.setTimeout(150_000);
    await signUp(page, unique("aioff-email"));
    await quickSetup(page, "First Co (synthetic)");
    await page.goto(`${BASE}/orgs`);
    await page.getByLabel("Workspace name").fill(`Second Co ${Date.now()}`);
    await page.getByRole("button", { name: "Create workspace" }).click();
    await expect(page).toHaveURL(/\/orgs\/[^/]+\/welcome/, { timeout: 20_000 });
    await expect(page.getByText("Step 1 of 3")).toBeVisible();
    await page.getByRole("radio", { name: /Roofing/ }).check();
    await page.getByLabel(/Service-area ZIP/).fill("30303");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("heading", { name: "Connect your email" })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("Step 2 of 3")).toBeVisible();
    await page.getByRole("button", { name: "Skip for now" }).click();
    await expect(page.getByRole("heading", { name: "What should Nodwright watch?" })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("Step 3 of 3")).toBeVisible();
  });

  test("forgot password is honest and shows the support contact only because one is set", async ({ page }) => {
    await page.goto(`${BASE}/forgot-password`);
    await expect(page).toHaveTitle(/Reset your password/);
    await expect(page.getByRole("heading", { level: 1, name: "Reset your password" })).toBeVisible();
    await expect(page.getByRole("button", { name: /Send reset link/i })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "help@e2e.test" })).toHaveAttribute("href", "mailto:help@e2e.test");
    await expect(page.getByText(/we'll reset it for you/i)).toHaveCount(0);
    await page.goto(`${BASE}/help`);
    await expect(page.getByRole("heading", { name: "Need a hand?" })).toBeVisible();
    await expect(page.getByRole("link", { name: "help@e2e.test" })).toBeVisible();
  });
});
