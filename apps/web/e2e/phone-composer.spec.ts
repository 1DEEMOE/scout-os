import { expect, test, type Page } from "@playwright/test";

/** Demo mode (MOCK model, the default e2e server): the composer must clear the bottom tab bar on a small phone. */
const PW = "synthetic passphrase 42";
const unique = (tag: string) => `${tag}-${Date.now()}-${Math.floor(Math.random() * 1e4)}@e2e.test`;

async function signUp(page: Page) {
  for (let attempt = 0; ; attempt++) {
    await page.goto("/sign-up");
    await page.getByLabel("Name").fill("Ada Tester");
    await page.getByLabel("Email").fill(unique("demo-phone"));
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

test("demo mode on a small phone (390x664): the composer sits above the tab bar", async ({ browser }) => {
  test.setTimeout(150_000);
  const context = await browser.newContext({ viewport: { width: 390, height: 664 } });
  const page = await context.newPage();
  await signUp(page);
  await page.getByLabel("Business name").fill("Demo Phone HVAC (synthetic)");
  await page.getByRole("button", { name: "Create my workspace" }).click();
  await expect(page).toHaveURL(/\/orgs\/[0-9a-f-]+\?welcome=1/, { timeout: 30_000 });
  const nav = await page.getByRole("navigation", { name: "Primary" }).last().boundingBox();
  expect(nav, "bottom tab bar is rendered").not.toBeNull();
  const box = await page.locator("#composer form").boundingBox();
  expect(box, "composer is rendered").not.toBeNull();
  expect(box!.y + box!.height, "composer bottom is above the tab bar").toBeLessThanOrEqual(nav!.y);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await context.close();
});
