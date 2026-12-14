import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { evidenceDir } from "./evidence-dir";

/**
 * Phase 4 evidence: native-resolution screenshots of every onboarding stage (desktop and phone, light and dark), and a scripted usability run
 * of five scenarios. Label-gated (ONBOARD_LABEL) because it writes evidence, not product assertions.
 *
 * WHAT THE MEASUREMENTS ARE: a scripted developer run at machine speed. It counts the fields filled, the controls used, the validation messages
 * met and the time the server took to answer each Continue. It is NOT a measure of how long a person takes, and it is not customer testing. A
 * five-minute activation is a target; this file records what a human run must be compared against, and never claims it.
 */
const label = process.env.ONBOARD_LABEL;
test.skip(!label, "evidence capture: set ONBOARD_LABEL");
const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { emptyOrgId: string; scoutOrgId: string; intelOrgId: string; password: string };
const root = path.resolve(import.meta.dirname, "..");
const shots = evidenceDir(`onboarding-${label}`);
const cleanup = () => execSync("npx tsx e2e/acquisition-fixture.ts --cleanup", { cwd: root, env: process.env, stdio: "pipe" });
test.describe.configure({ mode: "serial" });
test.beforeAll(cleanup);
test.afterAll(cleanup);

async function signIn(page: Page, email: string) {
  for (let attempt = 0; ; attempt++) {
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(seed.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    try { await expect(page).toHaveURL(/\/orgs$/, { timeout: 5000 }); return; } catch (err) { if (attempt >= 3) throw err; await page.waitForTimeout(61_000); }
  }
}
const cont = (page: Page) => page.getByRole("button", { name: /^(Continue|Review my plan)$/ });

type Scenario = { id: string; name: string; description: string; ideal: string; city: string; radius: number; objective?: string; exclusions?: string };
const SCENARIOS: Scenario[] = [
  { id: "mobile-auto-glass", name: "Ascend Auto Glass (synthetic)", description: "I run a mobile windshield repair and replacement service. I want more commercial customers.", ideal: "dealerships and fleet managers", city: "Atlanta, GA", radius: 50, objective: "Build commercial relationships" },
  { id: "commercial-cleaning", name: "Peachtree Cleaning (synthetic)", description: "Commercial cleaning company for offices and clinics.", ideal: "property managers and medical offices", city: "Atlanta, GA", radius: 25 },
  { id: "salon", name: "Studio Nine Salon (synthetic)", description: "Hair salon and beauty studio offering cuts, colour and styling.", ideal: "", city: "Atlanta, GA", radius: 10 },
  { id: "professional-service", name: "Hale Accounting (synthetic)", description: "Small accounting and bookkeeping firm for local businesses.", ideal: "small business owners", city: "Atlanta, GA", radius: 25, exclusions: "competitors" },
  { id: "custom", name: "Happy Tails (synthetic)", description: "Dog walking and pet sitting for busy families.", ideal: "busy families", city: "Atlanta, GA", radius: 10 },
];

test("usability run: five scenarios (scripted developer run, not customer testing)", async ({ browser }) => {
  test.setTimeout(540_000);
  const results: unknown[] = [];
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const page = await ctx.newPage();
  await signIn(page, "owner@e2e.test");
  for (const s of SCENARIOS) {
    cleanup();
    let interactions = 0, fields = 0; const waits: number[] = [];
    const fill = async (loc: ReturnType<Page["getByLabel"]>, v: string) => { await loc.fill(v); interactions += 1; fields += 1; };
    const t0 = Date.now();
    await page.goto(`/orgs/${seed.emptyOrgId}/scout/start`);
    const loaded = Date.now() - t0;
    await fill(page.getByLabel("Business name"), s.name);
    await fill(page.getByLabel("What does your business do?"), s.description);
    const step = async () => { const t = Date.now(); await cont(page).click(); interactions += 1; await expect(page.getByRole("status").first()).toBeVisible(); waits.push(Date.now() - t); };
    await step();
    await fill(page.getByLabel("City", { exact: true }), s.city);
    await page.getByLabel(`${s.radius} miles`).check(); interactions += 1;
    await step();
    if (s.ideal) await fill(page.getByLabel(/Who would you most like as customers/), s.ideal);
    if (s.objective) { await page.getByLabel(s.objective).check(); interactions += 1; }
    if (s.exclusions) await fill(page.getByLabel(/Anyone you do not want/), s.exclusions);
    await cont(page).click(); interactions += 1;
    await expect(page.getByRole("heading", { name: "Your plan, for you to check" })).toBeVisible();
    const canConfirm = await page.getByRole("button", { name: "Confirm this plan" }).isEnabled();
    const blockers = await page.getByTestId("blockers").count();
    const headline = (await page.getByTestId("plan-headline").textContent())?.trim();
    const capStates = (await page.getByTestId("capabilities").locator("li").allTextContents()).map((t) => t.replace(/\s+/g, " ").slice(0, 70));
    let confirmed = false;
    if (canConfirm) { await page.getByRole("button", { name: "Confirm this plan" }).click(); interactions += 1; await expect(page.getByTestId("finished")).toBeVisible(); confirmed = true; }
    const problems = await page.getByRole("alert").count();
    results.push({ scenario: s.id, fieldsFilled: fields, interactions, planConfirmable: canConfirm, confirmed, blockersShown: blockers > 0, validationAlertsAtEnd: problems, pageLoadMs: loaded, continueResponseMs: waits, totalScriptedMs: Date.now() - t0, headline, capabilities: capStates, representsAs: canConfirm ? "ready-made plan, confirmable" : "no ready-made plan: answers saved, plan not confirmable" });
  }
  await ctx.close();
  writeFileSync(path.join(shots, "usability.json"), JSON.stringify({ kind: "SCRIPTED DEVELOPER RUN at machine speed. Not human timing. Not customer testing.", viewport: "390x844 touch", results }, null, 2));
});

test("screenshots: every stage, desktop and phone, light and dark", async ({ browser }) => {
  test.setTimeout(540_000);
  cleanup();
  for (const [vpName, vp] of [["desktop", { width: 1366, height: 900 }], ["phone", { width: 390, height: 844 }]] as const) {
    for (const scheme of ["light", "dark"] as const) {
      cleanup();
      const ctx = await browser.newContext({ viewport: vp, colorScheme: scheme, hasTouch: vpName === "phone" }); const page = await ctx.newPage();
      await signIn(page, "owner@e2e.test");
      const snap = async (n: string) => { await page.waitForTimeout(250); await page.screenshot({ path: path.join(shots, `${vpName}-${scheme}-${n}.png`) }); };
      await page.goto(`/orgs/${seed.emptyOrgId}/scout/start`);
      await snap("01-step1-empty");
      await cont(page).click(); await snap("02-step1-validation-errors");
      await page.getByLabel("Business name").fill("Ascend Auto Glass (synthetic)");
      await page.getByLabel("What does your business do?").fill("I run a mobile windshield repair and replacement service. I want more commercial customers.");
      await cont(page).click(); await snap("03-step2-area");
      await page.getByLabel("Across the country").check(); await snap("04-step2-unsupported-area");
      await page.getByLabel("Near a place I work from").check();
      await page.getByLabel("City", { exact: true }).fill("Smalltown"); await page.getByLabel("State", { exact: true }).fill("ZZ"); await cont(page).click();
      await page.getByRole("button", { name: "2. Where you work" }).click(); await snap("05-step2-unplaced-city");
      await page.getByLabel("City", { exact: true }).fill("Atlanta, GA"); await page.getByLabel("50 miles").check(); await cont(page).click();
      await page.getByLabel(/Who would you most like as customers/).fill("dealerships and fleet managers"); await snap("06-step3-customers");
      await cont(page).click(); await expect(page.getByTestId("plan-headline")).toBeVisible(); await snap("07-review-top");
      await page.getByTestId("capabilities").scrollIntoViewIfNeeded(); await snap("08-review-capabilities-and-sources");
      await page.getByRole("button", { name: "Confirm this plan" }).click(); await expect(page.getByTestId("finished")).toBeVisible(); await snap("09-completed-and-transition");
      await page.goto(`/orgs/${seed.emptyOrgId}/scout/start`); await snap("10-existing-customer-review");
      await page.getByRole("button", { name: "Save changes to my plan" }).click(); await expect(page.getByTestId("replace-confirm")).toBeVisible(); await snap("11-replace-confirmation");
      cleanup();
      await page.goto(`/orgs/${seed.scoutOrgId}/scout/start`);
      if (!(await page.getByLabel("Business name").isVisible().catch(() => false))) await page.getByRole("button", { name: "1. Your business" }).click();
      await page.getByLabel("Business name").fill("Happy Tails (synthetic)"); await page.getByLabel("What does your business do?").fill("Dog walking and pet sitting for busy families.");
      await cont(page).click(); await page.getByLabel("Near a place I work from").check(); await page.getByLabel("City", { exact: true }).fill("Atlanta, GA"); await page.getByLabel("10 miles").check(); await cont(page).click(); await cont(page).click();
      await expect(page.getByTestId("blockers")).toBeVisible(); await snap("12-custom-industry-review");
      await ctx.close();
    }
  }
  const viewer = await browser.newContext({ viewport: { width: 1366, height: 900 } }); const vp = await viewer.newPage();
  await signIn(vp, "viewer@e2e.test"); await vp.goto(`/orgs/${seed.scoutOrgId}/scout/start`); await vp.screenshot({ path: path.join(shots, "desktop-light-13-viewer-not-allowed.png") });
  await viewer.close();
});
