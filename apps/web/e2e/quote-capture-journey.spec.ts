import { execSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { evidenceDir } from "./evidence-dir";

/**
 * Ascend Auto Glass, first-party quote capture, through the real web app. PRACTICE data only: real consumer collection is switched off.
 *   register -> workspace (Auto glass) -> Lead Finder plan -> add a practice request -> it is NOT a lead until confirmed -> confirm with the customer ->
 *   it appears in Find customers -> save to CRM -> start the quote -> prepare estimate -> owner confirms prices and business details -> send for approval ->
 *   approve -> customer booked -> schedule and dispatch -> start work -> mark done -> revenue shown on the job.
 * Test mechanism: only the Pro plan for this disposable workspace (operator action), as in the other journeys.
 */
const root = path.resolve(import.meta.dirname, "..");
const out = evidenceDir("quote-capture");
mkdirSync(out, { recursive: true });
const PW = "synthetic passphrase 42";
const stamp = Date.now();

test("quote capture: practice request to completed job and revenue (auto glass, AI off)", async ({ page }) => {
  test.setTimeout(240_000);
  const errors: string[] = []; page.on("pageerror", (e) => errors.push(e.message));
  await page.setViewportSize({ width: 1280, height: 900 });

  await page.goto("/sign-up");
  await page.getByLabel("Name").fill("Synthetic Owner"); await page.getByLabel("Email").fill(`quote-${stamp}@e2e.test`); await page.getByLabel("Password").fill(PW);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/orgs$/, { timeout: 30_000 });

  await page.getByLabel("Business name").fill(`Ascend Auto Glass ${stamp}`);
  await page.getByLabel("Not listed? Type it").fill("auto glass");
  await page.getByRole("list", { name: "Matching business types" }).getByRole("button", { name: /auto glass/i }).click();
  await page.getByRole("button", { name: "Create my workspace" }).click();
  await expect(page).toHaveURL(/\/orgs\/[0-9a-f-]+(\?|\/)/, { timeout: 60_000 });
  const orgId = page.url().match(/\/orgs\/([0-9a-f-]{36})/)![1]!;
  execSync(`npx tsx e2e/journey-b-fixture.ts --plan-org ${orgId}`, { cwd: root, env: process.env, stdio: "pipe" });

  // acquisition plan so Find customers has a confirmed service
  await page.goto(`/orgs/${orgId}/scout/start`);
  await page.getByLabel("Business name").fill("Ascend Auto Glass");
  await page.getByLabel(/Services you offer/).fill("windshield replacement, chip repair");
  await page.getByLabel("What does your business do?").fill("Mobile windshield repair and replacement for drivers and fleets.");
  await page.getByRole("button", { name: /^Continue$/ }).click();
  await expect(page.getByRole("heading", { name: "Where do you work?" })).toBeVisible();
  await page.getByLabel("Near a place I work from").check();
  await page.getByLabel("City", { exact: true }).fill("Atlanta, GA");
  await page.getByLabel("25 miles").click();
  await page.getByRole("button", { name: /^Continue$/ }).click();
  await page.getByLabel(/Who would you most like as customers/).fill("drivers and fleet managers");
  await page.getByLabel("Build commercial relationships").click();
  await page.getByRole("button", { name: /^(Continue|Review my plan)$/ }).click();
  await page.getByRole("button", { name: "Confirm this plan" }).click();
  await expect(page.getByTestId("finished")).toBeVisible();
  await page.getByTestId("go-find").click();
  await page.getByTestId("services-input").fill("windshield replacement, chip repair");
  await page.getByTestId("confirm-services").click();
  await expect(page.getByTestId("search-demo")).toBeEnabled({ timeout: 15_000 });

  // 1. a practice request is recorded by the team
  await page.goto(`/orgs/${orgId}/scout/requests`);
  await expect(page.getByRole("heading", { level: 1, name: "Quote requests" })).toBeVisible();
  await expect(page.locator("main")).toContainText("Switched off");
  await page.getByLabel("Customer name").fill("Pat Example (practice)");
  await page.getByLabel("Customer email").fill("pat.example@example.test");
  await page.getByLabel("Vehicle year").fill("2019");
  await page.getByLabel("Vehicle make").fill("Honda");
  await page.getByLabel("Vehicle model").fill("Accord");
  await page.getByLabel("Service ZIP code").fill("30080");
  await page.getByLabel("Preferred date").fill("2026-12-21");
  await page.getByRole("button", { name: "Add practice request" }).click();
  const row = page.getByRole("listitem").filter({ hasText: "Pat Example (practice)" });
  await expect(row).toContainText("Practice (synthetic)");
  await expect(row).toContainText("Not yet confirmed");
  await page.screenshot({ path: path.join(out, "1-request.png"), fullPage: true });

  // 2. not confirmed, so it is not a lead
  await page.goto(`/orgs/${orgId}/scout/find`);
  await page.getByTestId("search-demo").click();
  await expect(page.getByTestId("demo-banner")).toBeVisible();
  await expect(page.getByTestId("opportunity").filter({ hasText: "Quote request:" })).toHaveCount(0);

  // 3. confirm with the customer
  await page.goto(`/orgs/${orgId}/scout/requests`);
  await page.getByRole("button", { name: "I confirmed this with the customer" }).click();
  await expect(row).toContainText("Confirmed with customer");

  // 4. now it is a first-party signal in Find customers, still labelled practice; save it to the CRM
  await page.goto(`/orgs/${orgId}/scout/find`);
  await page.getByTestId("search-demo").click();
  const card = page.getByTestId("opportunity").filter({ hasText: "Quote request:" });
  await expect(card).toHaveCount(1);
  await expect(card).toContainText(/Synthetic|practice/i);
  await card.getByTestId("save-prospect").click();
  await expect(card.getByTestId("saved-box")).toContainText("Not a confirmed buyer");
  await card.getByTestId("open-crm").click();
  await expect(page).toHaveURL(new RegExp(`/orgs/${orgId}/sales/contacts/`), { timeout: 30_000 });
  await page.screenshot({ path: path.join(out, "4-crm.png"), fullPage: true });

  // 5. start the quote: lands on the job with the customer's own answers
  await page.goto(`/orgs/${orgId}/scout/requests`);
  await page.getByRole("button", { name: "Start the quote" }).click();
  await expect(page).toHaveURL(new RegExp(`/orgs/${orgId}/jobs/[0-9a-f-]{36}`), { timeout: 30_000 });
  await expect(page.locator("main")).toContainText("Pat Example (practice)");
  await page.getByRole("button", { name: "Prepare estimate" }).click();
  await expect(page.getByText("Estimate total")).toBeVisible();
  await expect(page.locator("main")).toContainText("$583.00");
  await page.screenshot({ path: path.join(out, "5-estimate.png"), fullPage: true });
  const jobUrl = page.url();

  // 6. the owner confirms the prices are theirs and adds the business address; nothing is sent until then
  await expect(page.getByRole("button", { name: "Send estimate for approval" })).toBeDisabled();
  await page.goto(`/orgs/${orgId}/jobs`);
  await page.getByRole("button", { name: /I've reviewed these prices/ }).click();
  await expect(page.getByRole("button", { name: /I've reviewed these prices/ })).toHaveCount(0, { timeout: 15_000 });
  await page.getByLabel("Business address").fill("1 Practice Way, Smyrna, GA");
  await page.getByRole("button", { name: "Save business details" }).click();
  await expect(page.getByRole("button", { name: "Save business details" })).toHaveCount(0, { timeout: 15_000 });
  await page.goto(jobUrl);
  await expect(page.getByRole("button", { name: "Send estimate for approval" })).toBeEnabled({ timeout: 15_000 });
  await page.getByRole("button", { name: "Send estimate for approval" }).click();
  // wait for the job to actually reach approval_pending ("Back to draft" only renders then); the old /approval/i match was already satisfied by the button label itself, so on a slow runner the page navigated away before the approval was filed
  await expect(page.getByRole("button", { name: "Back to draft" })).toBeVisible({ timeout: 30_000 });

  // 7. the owner approves it once; the (mock) mailer sends and the job moves on
  await page.goto(`/orgs/${orgId}/approvals`);
  await page.screenshot({ path: path.join(out, "7-approval.png"), fullPage: true });
  await expect(page.getByRole("button", { name: "Approve once" })).toHaveCount(1);
  await page.getByRole("button", { name: "Approve once" }).click();
  await expect(page.getByRole("button", { name: "Approve once" })).toHaveCount(0, { timeout: 15_000 });
  await expect.poll(async () => { await page.goto(jobUrl); return await page.getByRole("button", { name: "Customer booked" }).count(); }, { timeout: 90_000, intervals: [2000] }).toBeGreaterThan(0);

  // 8. booked, scheduled with a crew member, dispatched
  await page.getByRole("button", { name: "Customer booked" }).click();
  await expect(page.getByLabel("Job date")).toBeVisible({ timeout: 15_000 });
  await page.getByLabel("Job date").fill("2026-12-21");
  await page.getByRole("checkbox").first().check();
  await page.getByRole("button", { name: "Dispatch crew" }).click();
  await expect(page.getByRole("button", { name: "Start work" })).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: path.join(out, "8-dispatched.png"), fullPage: true });

  // 9. work done; the finished job carries the revenue
  await page.getByRole("button", { name: "Start work" }).click();
  await page.getByRole("button", { name: "Mark done" }).click();
  await expect(page.locator("main")).toContainText(/done/i, { timeout: 15_000 });
  await expect(page.locator("main")).toContainText("$583.00");
  await page.screenshot({ path: path.join(out, "9-done.png"), fullPage: true });

  // 10. the strategy becomes a plan the owner can read, approve, run (practice only) and cancel
  await page.goto(`/orgs/${orgId}/scout/find`);
  await expect(page.getByTestId("acquisition-path")).toBeVisible();
  await page.getByRole("link", { name: "See and approve your acquisition plan" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Acquisition plan" })).toBeVisible();
  await page.getByRole("button", { name: "Draft my acquisition plan" }).click();
  await expect(page.getByText("Waiting for approval")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: "Run a practice search now" })).toHaveCount(0);
  await expect(page.locator("main")).toContainText("Background monitoring: off");
  await page.getByRole("button", { name: "Approve this plan" }).click();
  await expect(page.getByRole("button", { name: "Run a practice search now" })).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "Run a practice search now" }).click();
  await expect(page.getByText(/practice run found/)).toBeVisible({ timeout: 15_000 });
  await expect(page.locator("main")).toContainText("Nothing was sent");
  await page.screenshot({ path: path.join(out, "10-plan.png"), fullPage: true });
  await page.getByRole("button", { name: "Cancel plan" }).click();
  await expect(page.getByRole("button", { name: "Run a practice search now" })).toHaveCount(0, { timeout: 15_000 });

  expect(errors).toEqual([]);
});
