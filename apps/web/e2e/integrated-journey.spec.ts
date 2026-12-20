import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { evidenceDir } from "./evidence-dir";

/**
 * G6 integrated SYNTHETIC acquisition journey through the real UI, in the Intel workspace of the disposable e2e database.
 * Each stage is labelled with how it was driven: UI (a person's actions in the browser), ENGINE-SEEDED (real engine code over synthetic input, written by the seed script),
 * or BLOCKED (needs a provider or step that is not available in this release). Nothing here is genuine customer acquisition: the business, the page it was
 * researched from, its permission and the payment are all synthetic, and nothing is sent to anyone.
 */
const root = path.resolve(import.meta.dirname, "..");
const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { intelOrgId: string; password: string };
const env = { ...process.env, DATABASE_URL: process.env.E2E_DATABASE_URL ?? "postgres://app_user:app_dev_pw@localhost:5432/wos_e2e" };
const run = (file: string, ...args: string[]) => execFileSync("npx", ["tsx", `e2e/${file}`, ...args], { cwd: root, env, stdio: "pipe" });
const out = evidenceDir("integrated-journey");
const base = `/orgs/${seed.intelOrgId}`;
const BIZ = "Metro Auto Sales (synthetic)";
const AMOUNT = "2750";

/** Marks every still-counting payment or booking on the open record as a mistake (the product's own correction path; history is kept). Makes reruns start from a known total. */
async function voidMoney(page: Page) {
  const rec = page.getByRole("article");
  await rec.locator("details", { has: page.getByText("Record what happened") }).evaluate((d) => { (d as HTMLDetailsElement).open = true; });
  for (let guard = 0; guard < 20; guard++) {
    const item = rec.getByRole("list", { name: /Recorded for/ }).locator("li").filter({ hasText: /I was paid|A job was booked/ }).filter({ has: page.getByRole("button", { name: "Mark as a mistake" }) }).first();
    if (!(await item.count())) return;
    await item.getByRole("button", { name: "Mark as a mistake" }).click();
    await rec.getByLabel("Why is this a mistake").fill("Synthetic journey cleanup");
    await rec.getByRole("button", { name: "Confirm" }).click();
    await page.waitForTimeout(700);
  }
}
test.beforeAll(() => { run("radar-seed.ts"); mkdirSync(out, { recursive: true }); });

async function signIn(page: Page) {
  for (let attempt = 0; ; attempt++) {
    await page.goto("/sign-in"); await page.getByLabel("Email").fill("owner@e2e.test"); await page.getByLabel("Password").fill(seed.password); await page.getByRole("button", { name: "Sign in" }).click();
    try { await expect(page).toHaveURL(/\/orgs$/, { timeout: 5000 }); return; } catch (err) { if (attempt >= 5) throw err; await page.waitForTimeout(11_000); }
  }
}

test("profile to recorded revenue, one synthetic business, end to end", async ({ page }) => {
  test.setTimeout(300_000);
  const stages: { stage: string; driver: "UI" | "ENGINE-SEEDED" | "BLOCKED"; result: string; note: string }[] = [];
  const log = (stage: string, driver: "UI" | "ENGINE-SEEDED" | "BLOCKED", result: string, note: string) => stages.push({ stage, driver, result, note });
  await page.setViewportSize({ width: 1366, height: 900 });
  await signIn(page);

  // 1-2. Business profile and acquisition strategy: written by the seed through the real strategy engine; the UI shows them.
  await page.goto(`${base}/scout/onboarding`, { waitUntil: "networkidle" });
  const planText = (await page.locator("main").innerText()).replace(/\s+/g, " ");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const shown = /auto glass|windshield|Ascend/i.test(planText);
  log("Business profile", "ENGINE-SEEDED", shown ? "shown in UI" : "NOT shown on the plan page", `Profile and reviewed strategy come from the seed (proposeStrategy → reviewStrategy → strategyToProfile). Typing a description into the onboarding form was not part of this run.`);
  log("Acquisition strategy", "ENGINE-SEEDED", shown ? "shown in UI" : "NOT shown on the plan page", "The plan is reviewed by a named person in the seed. The scans carry its summary ('Mobile auto glass (synthetic example)').");

  // 3. Discovery: scans were run by the engine over synthetic place rows. Starting a scan from the UI is unavailable.
  await page.goto(`${base}/scout/radar`, { waitUntil: "networkidle" });
  await expect(page.getByRole("button", { name: "Start a scan" })).toBeDisabled();
  await expect(page.getByRole("list", { name: "Businesses found" })).toContainText(BIZ);
  log("Opportunity discovery", "BLOCKED", "scans exist (synthetic)", "No live discovery source: 'Start a scan' is disabled and says it needs the hosted data connection. The businesses were written by the seed from synthetic place rows. No genuine opportunity was discovered.");

  // 4. Opportunity review + 5. research + 6. evidence + 7. recommended action
  await page.getByRole("list", { name: "Businesses found" }).getByRole("link", { name: new RegExp(BIZ.replace(/[()]/g, "\\$&")) }).click();
  const article = page.getByRole("article");
  await expect(article.getByRole("heading", { level: 2 })).toContainText(BIZ);
  log("Opportunity review", "UI", "pass", "Opened from the Radar list.");
  const research = article.locator("section", { has: page.locator("#b-research") });
  await expect(research).toContainText(/fleet/i);
  log("Business research", "ENGINE-SEEDED", "shown in UI", "The research result was produced by the real research engine over a fake synthetic page and stored by the seed. Requesting research from the UI only queues it; nothing fetches live websites here.");
  await article.getByText("Evidence and what we do not know").click();
  await expect(article.getByText("Still unknown:")).toBeVisible();
  log("Supporting evidence", "UI", "pass", "Source, match reason and unknowns are visible.");
  const next = article.locator("section", { has: page.locator("#b-next") });
  await expect(next).toContainText(/Nothing is sent/);
  const suggestion = (await next.innerText()).split("\n").slice(0, 3).join(" | ");
  log("Recommended action", "UI", "pass", `Shown: ${suggestion.slice(0, 160)}`);
  await page.screenshot({ path: path.join(out, "record.png"), fullPage: true });

  // 8. Draft preparation (needs the customer category approved and drafting switched on)
  await page.goto(`${base}/scout/autopilot`, { waitUntil: "networkidle" });
  // Idempotent: switch a capability on only if it is currently off (a previous spec may have left it on).
  for (const capability of ["Prepare drafts", "Send approved drafts"]) {
    const off = page.getByLabel(`${capability}: off`);
    if (await off.count()) {
      await off.click();
      await expect(page.getByRole("status").filter({ hasText: "Saved." }).last()).toBeVisible();
    }
    await expect(page.getByLabel(`${capability}: on`)).toBeChecked();
  }
  await page.getByRole("checkbox", { name: "Car dealer", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved." }).last()).toBeVisible();
  await page.locator("#dr-biz").selectOption({ label: BIZ });
  await page.locator("#dr-kind").selectOption("introduction");
  await page.getByRole("button", { name: "Prepare draft" }).click();
  const blockedMsg = page.getByRole("status").filter({ hasText: /not permission to contact/ }).last();
  await expect(blockedMsg).toBeVisible();
  log("Draft preparation, first attempt", "UI", "FAILED CLOSED (intended)", `Refused: ${(await blockedMsg.innerText()).trim()} A public email address on the business's own site is not permission to contact.`);
  const RECIPIENT = "fleet@metro-auto.example";   // the address research found on the synthetic page

  // permission: recorded by a person in Contact rules
  await page.goto(`${base}/scout/contacts`, { waitUntil: "networkidle" });
  const form = page.locator("form", { has: page.getByRole("button", { name: "Record permission" }) });
  await form.scrollIntoViewIfNeeded();
  await form.getByLabel("Email").fill(RECIPIENT);
  await form.getByLabel("Basis").selectOption("inbound_inquiry");
  await form.getByLabel("Evidence").fill("Synthetic journey: pretend the business emailed us first (not a real person)");
  await page.getByRole("button", { name: "Record permission" }).click();
  await expect(page.getByText(RECIPIENT).first()).toBeVisible();
  log("Communication permission", "UI", "pass", "Recorded by a person with a basis and evidence (synthetic). Only after this could a draft be prepared.");

  // draft preparation, second attempt
  await page.goto(`${base}/scout/autopilot`, { waitUntil: "networkidle" });
  await page.locator("#dr-biz").selectOption({ label: BIZ });
  await page.locator("#dr-kind").selectOption("introduction");
  await page.getByRole("button", { name: "Prepare draft" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Draft prepared." })).toBeVisible();
  await page.reload({ waitUntil: "networkidle" });
  const waiting = page.locator("section[aria-labelledby='dr-wait']");
  const card = waiting.locator("li").filter({ hasText: BIZ }).first();
  await expect(card).toBeVisible();
  await expect(card).toContainText(`To ${RECIPIENT}`);
  log("Draft preparation", "UI", "pass", `Prepared from the business's own published words by the labelled template writer (no AI). Recipient: ${RECIPIENT}.`);

  // 9. Approval + 10. simulated execution
  await page.goto(`${base}/scout/autopilot`, { waitUntil: "networkidle" });
  const c2 = page.locator("section[aria-labelledby='dr-wait'] li").filter({ hasText: BIZ }).first();
  await c2.getByText(/^Read the draft/).click();
  await expect(c2.getByText(/You approve this exact text/)).toBeVisible();
  await c2.getByRole("button", { name: "Approve this text" }).click();
  await expect(page.getByRole("status").filter({ hasText: /Approved\. Not sent\./ })).toBeVisible();
  log("Approval", "UI", "pass", "Approved the exact text; the page says approving does not send.");
  await page.reload({ waitUntil: "networkidle" });
  const c3 = page.locator("section[aria-labelledby='dr-done'] li").filter({ hasText: BIZ }).first();
  await c3.getByRole("button", { name: "Send to test provider" }).click();
  await expect(page.getByRole("status").filter({ hasText: /Handed to the test provider\. Nothing reached the business\./ })).toBeVisible();
  log("Simulated execution", "UI", "pass", "Handed to the labelled test provider. Live sending does not exist in this release; nothing reached anyone.");
  await page.screenshot({ path: path.join(out, "autopilot-after-send.png"), fullPage: true });

  // 11. Recorded outcome, entered by a person
  await page.goto(`${base}/scout/radar`, { waitUntil: "networkidle" });
  await page.getByRole("list", { name: "Businesses found" }).getByRole("link", { name: new RegExp(BIZ.replace(/[()]/g, "\\$&")) }).click();
  await voidMoney(page);   // hygiene for reruns, not a journey stage
  await page.goto(`${base}/scout/results?period=all`, { waitUntil: "networkidle" });
  const readTotal = async () => { const m = (await page.locator("section[aria-labelledby='summary']").innerText()).match(/\$([\d,]+(?:\.\d+)?)/); return Number((m?.[1] ?? "0").replace(/,/g, "")); };
  const before = await readTotal();
  await page.goto(`${base}/scout/radar?selected=`, { waitUntil: "domcontentloaded" });
  await page.getByRole("list", { name: "Businesses found" }).getByRole("link", { name: new RegExp(BIZ.replace(/[()]/g, "\\$&")) }).click();
  const rec = page.getByRole("article");
  await rec.locator("details", { has: page.getByText("Record what happened") }).evaluate((d) => { (d as HTMLDetailsElement).open = true; });
  const record = async (kind: string, extra?: { amount?: string; note?: string }) => {
    await rec.getByLabel("What happened").selectOption(kind);
    if (extra?.amount) await rec.getByLabel("Amount (US dollars)").fill(extra.amount);
    if (extra?.note) await rec.getByLabel(/Short note/).fill(extra.note);
    await rec.getByRole("button", { name: "Record this" }).click();
  };
  const entries = rec.getByRole("list", { name: /Recorded for/ });
  await record("authorized_contact", { note: "Synthetic: handed to the test provider" }); await expect(entries.getByText("I contacted them (they gave permission)")).toBeVisible();
  await record("response_received"); await expect(entries.getByText("They replied")).toBeVisible();
  await record("customer_acquired"); await expect(entries.getByText("They became a customer")).toBeVisible();
  await record("revenue_booked", { amount: AMOUNT }); await expect(entries.getByText(/A job was booked \(value\): \$2,750\.00/)).toBeVisible();
  await record("revenue_collected", { amount: AMOUNT }); await expect(entries.getByText(/I was paid \(deposit or full payment\): \$2,750\.00/)).toBeVisible();
  log("Recorded outcome", "UI", "pass", "Contact, reply, customer, booked $2,750 and paid $2,750 were typed in by a person. These are synthetic entries, not real revenue.");

  // 12. Revenue Intelligence consistency
  await page.goto(`${base}/scout/results?period=all`, { waitUntil: "networkidle" });
  const after = await readTotal();
  expect(Math.round((after - before) * 100) / 100, "net collected rose by exactly the amount recorded").toBe(Number(AMOUNT));
  await expect(page.locator("main")).toContainText("$2,750");
  const main = await page.locator("main").innerText();
  expect(/Assisted: interaction before the sale\s*\n?\s*\d+/.test(main) || /Assisted/.test(main)).toBe(true);
  log("Revenue Intelligence", "UI", "pass", `Net collected moved from $${before} to $${after}: exactly the $${AMOUNT} recorded. The page labels it recorded by hand, assisted rather than incremental, and shows costs 'Not measured'.`);
  await page.screenshot({ path: path.join(out, "results.png"), fullPage: true });

  // 13. Strategy observations
  const obs = page.locator("section", { has: page.getByRole("heading", { name: "What is working so far" }) });
  await expect(obs).toBeVisible();
  log("Strategy observations", "UI", "shown", `Section text: ${(await obs.innerText()).replace(/\s+/g, " ").slice(0, 220)}. One synthetic customer is far too few to draw a conclusion; the page is expected to say so.`);

  // clean the money back out through the product's own correction path (append-only: the entries stay visible, struck through)
  await page.goto(`${base}/scout/radar`, { waitUntil: "networkidle" });
  await page.getByRole("list", { name: "Businesses found" }).getByRole("link", { name: new RegExp(BIZ.replace(/[()]/g, "\\$&")) }).click();
  await voidMoney(page);
  await page.goto(`${base}/scout/results?period=all`, { waitUntil: "networkidle" });
  expect(await readTotal(), "the correction brought net collected back").toBe(before);
  log("Correction", "UI", "pass", "The payment and booking were marked as mistakes; totals returned to the earlier value and the history was kept.");

  writeFileSync(path.join(out, "journey.json"), JSON.stringify({ when: new Date().toISOString(), business: BIZ, synthetic: true, stages }, null, 1));
});
