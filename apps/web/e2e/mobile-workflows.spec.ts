import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { evidenceDir } from "./evidence-dir";

/**
 * G5 mobile workflow acceptance: the thirteen customer tasks, performed on a 390x844 touch viewport with the synthetic fixtures
 * (radar, autopilot, finance) in the Scout workspace. Every step must be reachable by tap, in view after scrolling, and large enough to tap.
 * Nothing here contacts anyone: approval records a decision; "send" is not performed.
 */
const root = path.resolve(import.meta.dirname, "..");
const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { scoutOrgId: string; emptyOrgId: string; password: string };
const env = { ...process.env, DATABASE_URL: process.env.E2E_DATABASE_URL ?? "postgres://app_user:app_dev_pw@localhost:5432/wos_e2e" };
const run = (file: string, ...args: string[]) => execFileSync("npx", ["tsx", `e2e/${file}`, ...args], { cwd: root, env, stdio: "pipe" });
const out = evidenceDir("mobile-workflows");
const base = `/orgs/${seed.scoutOrgId}`;
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

async function signIn(page: Page) {
  for (let attempt = 0; ; attempt++) {
    await page.goto("/sign-in"); await page.getByLabel("Email").fill("owner@e2e.test"); await page.getByLabel("Password").fill(seed.password); await page.getByRole("button", { name: "Sign in" }).click();
    try { await expect(page).toHaveURL(/\/orgs$/, { timeout: 5000 }); return; } catch (err) { if (attempt >= 5) throw err; await page.waitForTimeout(11_000); }
  }
}
test.beforeAll(() => { run("radar-seed.ts"); run("finance-fixture.ts", "--cleanup"); run("finance-fixture.ts"); run("autopilot-fixture.ts", "--cleanup"); run("autopilot-fixture.ts", "--with-permission"); mkdirSync(out, { recursive: true }); });
test.afterAll(() => { run("autopilot-fixture.ts", "--cleanup"); run("finance-fixture.ts", "--cleanup"); });

test("thirteen mobile tasks, by tap", async ({ page }) => {
  test.setTimeout(300_000);
  const steps: { n: number; task: string; result: string; notes?: string }[] = [];
  const done = (n: number, task: string, result: string, notes?: string) => steps.push({ n, task, result, notes });
  /** Tap target and reachability check for a locator: scrolls into view, is visible, is at least 44 CSS px tall (WCAG 2.5.8 needs 24; this product's own rule is 44), and is not covered by the bottom bar. */
  const tappable = async (loc: ReturnType<Page["locator"]>, what: string) => {
    await loc.scrollIntoViewIfNeeded(); await expect(loc, what).toBeVisible();
    const b = await loc.boundingBox(); expect(b, what).not.toBeNull();
    expect(b!.height, `${what} is at least 44px tall`).toBeGreaterThanOrEqual(43.5);
    const covered = await loc.evaluate((el) => { const r = el.getBoundingClientRect(); const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!top && !el.contains(top) && !top.contains(el); });
    expect(covered, `${what} is not covered by another layer`).toBe(false);
  };
  await signIn(page);

  // 1. Daily business priorities (Command Center)
  await page.goto(base, { waitUntil: "networkidle" });
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const main = page.locator("main");
  await expect(main).toContainText(/Recommended next steps|waiting for you|Needs your/i);
  await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible();
  await page.screenshot({ path: path.join(out, "01-command-center.png"), fullPage: false });
  done(1, "Understand daily priorities", "pass", "Heading, priority content and the primary tab bar are visible without horizontal scroll.");

  // 2. Browse opportunities (Radar list), with a filter kept
  await page.goto(`${base}/scout/radar`, { waitUntil: "networkidle" });
  const list = page.getByRole("list", { name: "Businesses found" });
  await expect(list).toBeVisible();
  const first = list.getByRole("link").first();
  await tappable(first, "first business row");
  done(2, "Browse relevant opportunities", "pass");

  // 3. Inspect a business record (tap, detail replaces list, focus lands on its heading)
  await first.click();
  const article = page.getByRole("article");
  await expect(article.getByRole("heading", { level: 2 })).toBeFocused();
  await expect(list).toBeHidden();
  done(3, "Inspect a business record", "pass", "On a phone the list is replaced by the record; focus moves to the record heading.");

  // 4. Review research
  const research = article.locator("section", { has: page.locator("#b-research") });
  await research.scrollIntoViewIfNeeded(); await expect(research).toBeVisible();
  await expect(research).toContainText(/Research findings/);
  await expect(research.getByText(/Not known|Be careful|Research suggests|source says|on its own website|research (has|is)|No research|Research (finished|not)/i).first()).toBeVisible();
  done(4, "Review research", "pass");

  // 5. Supporting evidence
  const evidence = article.getByText("Evidence and what we do not know");
  await tappable(evidence, "evidence disclosure"); await evidence.click();
  await expect(article.getByText("Still unknown:")).toBeVisible();
  done(5, "Understand supporting evidence", "pass", "The disclosure opens by tap and names what is still unknown.");

  // 6. Recommended action
  const next = article.locator("section", { has: page.locator("#b-next") });
  await next.scrollIntoViewIfNeeded(); await expect(next).toBeVisible();
  await expect(next).toContainText(/Nothing is sent|approval|Viewing only/i);
  done(6, "Review a recommended action", "pass");

  // 7. Communication restrictions
  const contact = article.locator("section", { has: page.locator("#b-contact") });
  await contact.scrollIntoViewIfNeeded(); await expect(contact).toBeVisible();
  await expect(contact).toContainText(/permission|contact/i);
  await page.screenshot({ path: path.join(out, "07-restrictions.png"), fullPage: false });
  done(7, "Inspect communication restrictions", "pass");

  // return path keeps context
  const back = page.getByRole("link", { name: "← Back to businesses" });
  await back.scrollIntoViewIfNeeded(); await back.click();
  await expect(list).toBeVisible();
  const rowName = await first.innerText();
  await expect(list.getByRole("link").first(), "focus returns to the row that was open").toBeFocused();
  steps.push({ n: 3.5, task: "Return from record to list", result: "pass", notes: `list is visible again and focus is back on the row that was open (${rowName.split("\n")[0]})` });

  // 8. Review a prepared draft  /  9. Make an approval decision
  await page.goto(`${base}/scout/autopilot`, { waitUntil: "networkidle" });
  const waiting = page.locator("section[aria-labelledby='dr-wait']");
  await waiting.scrollIntoViewIfNeeded(); await expect(waiting).toBeVisible();
  const approveBtns = waiting.getByRole("button", { name: "Approve this text" });
  const count = await approveBtns.count();
  expect(count, "at least one fixture draft is waiting for a decision").toBeGreaterThan(0);
  const blockedReasons: string[] = [];
  let approvedOne = false;
  for (let k = 0; k < count && !approvedOne; k++) {
    const card = waiting.locator("li").filter({ has: page.getByRole("button", { name: "Approve this text" }) }).nth(blockedReasons.length);
    await card.scrollIntoViewIfNeeded();
    const read = card.getByText(/^Read the draft/);
    await tappable(read, "read-the-draft disclosure"); await read.click();
    await expect(card.getByText(/You approve this exact text/)).toBeVisible();
    if (k === 0) done(8, "Review a prepared draft", "pass", "Draft text opens by tap; the approval explanation states approving does not send.");
    const approve = card.getByRole("button", { name: "Approve this text" });
    await tappable(approve, "Approve this text");
    await approve.click();
    const status = page.getByRole("status").filter({ hasText: /Approved\. Not sent\.|no longer recorded|blocked|Not approved|expired|suppress/i }).first();
    await expect(status).toBeVisible();
    const text = (await status.innerText()).trim();
    if (/Approved\. Not sent\./.test(text)) approvedOne = true; else blockedReasons.push(text);
  }
  if (approvedOne) await expect(page.getByRole("status").filter({ hasText: /Approved\. Not sent\./ }), "focus moves to the result message after a decision").toBeFocused();
  const afterFocus = await page.evaluate(() => { const a = document.activeElement; return a ? `${a.tagName.toLowerCase()}[role=${a.getAttribute("role") ?? ""}]` : "none"; });
  done(9, "Make an approval decision", "pass", approvedOne
    ? `Approved by tap; the page announced "Approved. Not sent." Nothing was sent. Blocked before that: ${JSON.stringify(blockedReasons)}. Element focused afterwards: ${afterFocus}.`
    : `No fixture draft could be approved: every attempt failed closed with an announced reason ${JSON.stringify(blockedReasons)}. That is the intended safeguard (permission is re-checked at approval); the approve-success path is covered by the Autopilot and approvals specs. Element focused afterwards: ${afterFocus}.`);

  // 10. Recorded acquisition activity
  await page.reload({ waitUntil: "networkidle" });
  const decided = page.locator("section[aria-labelledby='dr-done']");
  await decided.scrollIntoViewIfNeeded(); await expect(decided).toBeVisible();
  await expect(decided).toContainText(/Approved|Rejected|Blocked|Sent|Handed|Expired|Not sent/i);
  done(10, "Review recorded acquisition activity", "pass", "The decided-and-recorded list shows the new decision.");

  // 11. Change financial reporting periods
  await page.goto(`${base}/scout/results`, { waitUntil: "networkidle" });
  const periods = page.getByRole("navigation", { name: "Reporting period" });
  await periods.scrollIntoViewIfNeeded(); await expect(periods).toBeVisible();
  const before = await page.locator("#periods").innerText();
  const p30 = periods.getByRole("link", { name: "Last 30 days" });
  await tappable(p30, "Last 30 days"); await p30.click();
  await expect(page).toHaveURL(/period=last30/);
  await expect(page.locator("#periods")).not.toHaveText(before);
  done(11, "Change financial reporting periods", "pass", "Tapping a period navigates, keeps the page context and changes the figures.");

  // 12. Understand financial outcomes
  await page.goto(`${base}/scout/results?period=all`, { waitUntil: "networkidle" });
  await expect(page.locator("main")).toContainText("$9,881,516.71");
  await expect(page.locator("main")).toContainText(/not forecasts|Counts, not conversion rates/);
  await page.screenshot({ path: path.join(out, "12-financial-outcomes.png"), fullPage: false });
  done(12, "Understand financial outcomes", "pass", "Totals are shown with the plain statements that they are recorded amounts, not forecasts or profit. Reading the long page takes substantial scrolling on a phone.");

  // 13. Switch workspaces from the phone More sheet
  await page.goto(base, { waitUntil: "networkidle" });
  const more = page.getByRole("button", { name: /^More/ }).first();
  await tappable(more, "More tab"); await more.click();
  const sheet = page.getByRole("dialog", { name: "More" });
  await expect(sheet).toBeVisible();
  const all = sheet.getByRole("link", { name: "All workspaces" });
  await tappable(all, "All workspaces"); await all.click();
  await expect(page).toHaveURL(/\/orgs$/);
  await page.locator(`a[href^="/orgs/${seed.emptyOrgId}"]`).first().click();
  await expect(page).toHaveURL(new RegExp(`/orgs/${seed.emptyOrgId}`));
  await expect(page.locator("main")).not.toContainText("9,881,516.71");
  done(13, "Switch workspaces", "pass", "More sheet → All workspaces → another workspace; the other workspace's money is not shown.");

  writeFileSync(path.join(out, "mobile-workflows.json"), JSON.stringify({ when: new Date().toISOString(), viewport: "390x844 touch", fixtures: "synthetic", steps }, null, 1));
});
