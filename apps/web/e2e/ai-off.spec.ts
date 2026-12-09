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

    // The banner is true for every industry: no "jobs" promise (roofing has no jobs workspace).
    await expect(page.getByText(/customers, jobs and invoices/i)).toHaveCount(0);
    await expect(page.getByText(/You can still add and manage your customers/)).toBeVisible();
    // Day one is quiet: no hours-saved guess, no first-reply stat, no jargon.
    await expect(page.getByText(/Hours saved|Time saved|First reply/)).toHaveCount(0);
    await expect(page.getByText(/missed|Pilot|speed-to-lead/i)).toHaveCount(0);

    // The customer link reads like adding a customer, not a Sales/Deal screen.
    await card.getByRole("link", { name: "Add your first customer" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Add your first customer" })).toBeVisible();
    await expect(page.getByLabel(/^Name/)).toHaveAttribute("placeholder", /^e\.g\. /);
    await page.getByLabel(/^Name/).fill("Maria Chen (synthetic)");
    await page.getByLabel(/^Phone/).fill("404-555-0123");
    await page.getByLabel(/What do they need/).fill("Roof replacement (synthetic)");
    await page.getByRole("button", { name: "Save customer" }).click();
    // It lands on a customer, not a deal.
    await expect(page).toHaveURL(new RegExp(`/orgs/${orgId}/sales/contacts/[0-9a-f-]+`), { timeout: 20_000 });
    await expect(page.getByText("Maria Chen (synthetic)").first()).toBeVisible();
    await expect(page.getByText(/Win probability|Mark won/)).toHaveCount(0);

    // Customers lists a real contact (not "Contacts 0").
    await page.goto(`${BASE}/orgs/${orgId}/sales`);
    await expect(page.getByRole("heading", { level: 1, name: "Customers" })).toBeVisible();
    await expect(page.getByText("Maria Chen (synthetic)").first()).toBeVisible();

    // The Getting started card moved on by itself.
    await page.goto(`${BASE}/orgs/${orgId}`);
    const after = page.getByRole("region", { name: "Getting started" });
    await expect(after).toContainText("Nice, your first customer is in");
    await expect(after.locator('li[data-done="true"]')).toHaveCount(1);
    // The done item keeps its plain name and says "· Done" (no strikethrough, no "Add another customer").
    const doneItem = after.locator('li[data-done="true"]');
    await expect(doneItem).toContainText("Add your first customer");
    await expect(doneItem).toContainText("· Done");
    await expect(after.getByText("Add another customer")).toHaveCount(0);

    // A customer is business data, not a remembered fact, and Forget has nothing to delete.
    await page.goto(`${BASE}/orgs/${orgId}/agents`);
    await expect(page.getByRole("heading", { name: "What your agents know" })).toBeVisible();
    await expect(page.getByText("Nothing saved yet. Add a fact below.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Forget" })).toHaveCount(0);
    await expect(page.getByText(/"tenantId"|ownerUserId/)).toHaveCount(0);
    await page.goto(`${BASE}/orgs/${orgId}/memory`);
    await expect(page.getByText(/Remembered by [A-Za-z0-9_-]{16,}/)).toHaveCount(0);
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
    // Chat is off here, so this page must not tell people to "forget it in chat".
    await expect(page.getByText(/in chat/i)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Forget" })).toHaveCount(1);
    await page.goto(`${BASE}/orgs/${orgId}/agents`);
    page.once("dialog", (d) => void d.accept());
    await page.getByRole("button", { name: "Forget" }).click();
    await expect(page.getByText("We close on Sundays (synthetic)")).toHaveCount(0);
  });

  test("on a small phone (390x664) the first step and the composer clear the tab bar, and nothing scrolls sideways", async ({ browser }) => {
    test.setTimeout(150_000);
    const context = await browser.newContext({ viewport: { width: 390, height: 664 } });
    const page = await context.newPage();
    await signUp(page, unique("aioff-m"));
    await quickSetup(page, "Phone Roofing (synthetic)");
    const nav = await page.getByRole("navigation", { name: "Primary" }).last().boundingBox();
    expect(nav, "bottom tab bar is rendered").not.toBeNull();
    const firstStep = await page.getByRole("region", { name: "Getting started" }).getByRole("link", { name: "Add your first customer" }).boundingBox();
    expect(firstStep, "first step is rendered").not.toBeNull();
    expect(firstStep!.y + firstStep!.height, "first step sits above the tab bar").toBeLessThanOrEqual(nav!.y);
    const banner = await page.getByText(/AI assistant is off for now/).first().boundingBox();
    expect(banner, "AI-off banner is rendered").not.toBeNull();
    expect(banner!.height, "banner is one or two lines on a phone").toBeLessThan(664 * 0.12);
    // The whole input box, not just the text area inside it, must sit above the tab bar.
    const box = await page.locator("#composer form").boundingBox();
    expect(box, "composer is rendered").not.toBeNull();
    expect(box!.y + box!.height, "composer bottom is above the tab bar").toBeLessThanOrEqual(nav!.y);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await context.close();
  });

  test("bad customer details get a friendly field message, and the customer page can be corrected", async ({ page }) => {
    test.setTimeout(150_000);
    await signUp(page, unique("cust-val"));
    const orgId = await quickSetup(page, "Validate Roofing (synthetic)");
    await page.goto(`${BASE}/orgs/${orgId}/sales/contacts/new`);
    await page.getByLabel(/^Name/).fill("   ");
    await page.getByRole("button", { name: "Save customer" }).click();
    await expect(page.getByText("Enter the customer's name")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/Something went wrong/)).toHaveCount(0);

    await page.getByLabel(/^Name/).fill("Tom Example (synthetic)");
    // The browser accepts this address; the server does not.
    await page.getByLabel(/^Email/).evaluate((el: HTMLInputElement) => { el.type = "text"; });
    await page.getByLabel(/^Email/).fill("tom@example");
    await page.getByRole("button", { name: "Save customer" }).click();
    await expect(page.getByText("Enter a valid email address")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/Something went wrong/)).toHaveCount(0);

    await page.getByLabel(/^Email/).fill("tom@example.com");
    await page.getByRole("button", { name: "Save customer" }).click();
    await expect(page).toHaveURL(new RegExp(`/orgs/${orgId}/sales/contacts/[0-9a-f-]+$`), { timeout: 20_000 });
    await expect(page).toHaveTitle(/Tom Example/);

    // Correct a typo.
    await page.getByRole("link", { name: "Edit details" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Edit customer" })).toBeVisible();
    await page.getByLabel(/^Name/).fill("Thomas Example (synthetic)");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page).toHaveURL(new RegExp(`/orgs/${orgId}/sales/contacts/[0-9a-f-]+$`), { timeout: 20_000 });
    await expect(page.getByRole("heading", { level: 1, name: "Thomas Example (synthetic)" })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("link", { name: "Add a deal" })).toBeVisible();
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

  test("a wrong password only suggests a reset where one can work", async ({ page }) => {
    const wrong = async (base: string) => {
      for (let attempt = 0; ; attempt++) {
        await page.goto(`${base}/sign-in`);
        await page.getByLabel("Email").fill("nobody@e2e.test");
        await page.getByLabel("Password").fill("not the passphrase 1");
        await page.getByRole("button", { name: "Sign in" }).click();
        const msg = page.getByText(/don't match|Too many attempts/);
        await expect(msg).toBeVisible({ timeout: 15_000 });
        if (/don't match/.test((await msg.textContent()) ?? "") || attempt >= 4) return (await msg.textContent()) ?? "";
        await page.waitForTimeout(11_000);
      }
    };
    // 3103 has a support contact: a reset (asking them) can work, so it may be offered.
    expect(await wrong(BASE)).toMatch(/don't match/);
    // The default server has no mailer and no support contact: no reset is promised.
    const noHelp = await wrong(`http://localhost:${process.env.E2E_PORT ?? "3100"}`);
    expect(noHelp).toMatch(/don't match/);
    expect(noHelp).not.toMatch(/reset/i);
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
