import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { evidenceDir } from "./evidence-dir";

/**
 * Phase 5C: the redesigned new-job form end to end on synthetic HVAC data: validation failure, network failure, success, and the
 * restricted (viewer) state. Assertions always run; screenshots are written only when OPS_SHOTS is set.
 */
const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { orgId: string; opsOrgId: string; password: string };
const label = process.env.OPS_SHOTS;
const shots = label ? evidenceDir(`ops-shots-${label}`) : "";
test.describe.configure({ mode: "serial" });

async function signIn(page: Page, email: string) {
  for (let attempt = 0; ; attempt++) {
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(seed.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    try { await expect(page).toHaveURL(/\/orgs$/, { timeout: 5000 }); return; } catch (err) { if (attempt >= 3) throw err; await page.waitForTimeout(61_000); }
  }
}

async function shot(page: Page, name: string) {
  if (shots) await page.screenshot({ path: path.join(shots, name), fullPage: true });
}

for (const [vp, size] of [["desktop", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }]] as const) {
  test(`new job workflow (${vp}): validation, network failure, success`, async ({ browser }) => {
    test.setTimeout(300_000);
    const ctx = await browser.newContext({ viewport: size, hasTouch: vp === "phone" });
    const page = await ctx.newPage();
    await signIn(page, "owner@e2e.test");
    await page.goto(`/orgs/${seed.opsOrgId}/jobs/new`);

    // Validation failure: nothing is sent, the first problem is focused, messages are specific.
    await page.getByRole("button", { name: "Create job" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "need fixing" })).toBeVisible();
    await expect(page.getByText("Enter the customer's name.")).toBeVisible();
    await expect(page.locator("#f-customerName")).toBeFocused();
    await expect(page).toHaveURL(/\/jobs\/new$/);
    await shot(page, `${vp}-light-jobs-new-validation.png`);

    await page.locator("#f-customerName").fill("Synthetic Customer Z");
    await page.locator("#f-customerEmail").fill("not-an-email");
    await page.getByRole("button", { name: "Create job" }).click();
    await expect(page.getByText("That doesn't look like an email address.")).toBeVisible();
    await page.locator("#f-customerEmail").fill("z@example.test");

    // Fill every required field from the pack (selects: first real option; numbers: 1; date: a fixed future date).
    // Conditional questions appear as earlier ones are answered, so keep passing until no required field is left empty.
    const required = page.locator("label:has(span.text-danger)");
    expect(await required.count()).toBeGreaterThan(0);
    for (let pass = 0; pass < 4; pass++) {
      const n = await required.count();
      for (let i = 0; i < n; i++) {
        const id = await required.nth(i).getAttribute("for");
        if (!id || id.startsWith("f-customer")) continue;
        const el = page.locator(`#${id}`);
        const tag = await el.evaluate((e) => e.tagName.toLowerCase());
        const type = await el.getAttribute("type");
        if ((await el.inputValue()) !== "") continue;
        if (tag === "select") await el.selectOption({ index: 1 });
        else if (type === "number") await el.fill("1");
        else if (type === "date") await el.fill("2026-12-20");
        else await el.fill("Synthetic request");
      }
    }

    // Network failure: the request is dropped; the form stays, keeps its input and says so.
    await page.route("**/api/trpc/**", (route) => (route.request().url().includes("jobs.create") ? route.abort() : route.continue()));
    await page.getByRole("button", { name: "Create job" }).click();
    await expect(page.getByRole("button", { name: "Create job" })).toBeEnabled();
    await expect(page).toHaveURL(/\/jobs\/new$/);
    await expect(page.getByText("couldn't confirm that the job was saved")).toBeVisible();
    await expect(page.getByText("Failed to fetch")).toHaveCount(0);
    await expect(page.locator("#f-customerName")).toHaveValue("Synthetic Customer Z");
    await shot(page, `${vp}-light-jobs-new-network-failure.png`);
    await page.unroute("**/api/trpc/**");

    // Success: lands on the new job.
    await page.getByRole("button", { name: "Create job" }).click();
    await expect(page).toHaveURL(/\/jobs\/[0-9a-f-]{8,}$/, { timeout: 20_000 });
    await expect(page.getByRole("heading", { name: "Job", exact: true })).toBeVisible();
    await expect(page.getByText("Synthetic Customer Z").first()).toBeVisible();
    await shot(page, `${vp}-light-jobs-new-success.png`);
    await ctx.close();
  });
}

test("restricted: a viewer cannot create jobs and is told why", async ({ browser }) => {
  test.setTimeout(200_000);
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await signIn(page, "viewer@e2e.test");
  await page.goto(`/orgs/${seed.orgId}/jobs/new`);
  await expect(page.getByText("Viewers can see jobs but can't create them")).toBeVisible();
  await expect(page.getByRole("button", { name: "Create job" })).toHaveCount(0);
  await shot(page, "desktop-light-jobs-new-restricted.png");
  await ctx.close();
});
