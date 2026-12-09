import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { evidenceDir } from "./evidence-dir";

const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { intelOrgId: string; password: string };
const shots = evidenceDir("autopilot");
async function signIn(page: Page, email: string) {
  for (let attempt = 0; ; attempt++) {
    await page.goto("/sign-in"); await page.getByLabel("Email").fill(email); await page.getByLabel("Password").fill(seed.password); await page.getByRole("button", { name: "Sign in" }).click();
    try { await expect(page).toHaveURL(/\/orgs$/, { timeout: 5000 }); return; } catch (err) { if (attempt >= 4) throw err; await page.waitForTimeout(11_000); }
  }
}
async function expectAccessible(page: Page, where: string) {
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(r.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`), `axe on ${where}`).toEqual([]);
}
test.beforeAll(() => { execSync("npx tsx e2e/radar-seed.ts", { cwd: path.resolve(import.meta.dirname, ".."), env: process.env, stdio: "pipe" }); });

test.describe("Autopilot control center (synthetic; proves settings persist and the page never claims a worker is running)", () => {
  test("honest state, settings persist, pause and resume, desktop + mobile, accessible", async ({ page }) => {
    test.setTimeout(180_000);
    await signIn(page, "owner@e2e.test");
    const url = `/orgs/${seed.intelOrgId}/scout/autopilot`;
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.goto(url);
    await expect(page.getByRole("heading", { level: 1, name: "Autopilot" })).toBeVisible();
    const openAdvanced = async () => { if (!(await page.locator("details#advanced").evaluate((el) => (el as HTMLDetailsElement).open))) await page.getByText("Advanced settings", { exact: true }).click(); };
    await openAdvanced();
    await expect(page.getByText("Scheduled scanning is off.")).toBeVisible();
    await expect(page.getByText(/nothing starts a scan until hosted scanning is separately turned on/)).toBeVisible();
    await expect(page.getByText("No scheduled run has happened. That is expected while nothing runs the schedule.")).toBeVisible();
    await expect(page.getByText(/Nothing is waiting for your approval\./)).toBeVisible();
    await expectAccessible(page, "autopilot (off)");

    await page.getByLabel("Keep looking for new businesses on a schedule").check();
    await page.getByLabel("How often").selectOption("daily");
    await page.getByLabel("Tell me about the daily summary").check();
    await page.getByLabel("Where").selectOption("email");
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
    await page.reload();
    await openAdvanced();
    await expect(page.getByLabel("Keep looking for new businesses on a schedule")).toBeChecked();
    await expect(page.getByLabel("How often")).toHaveValue("daily");
    await expect(page.getByText("Scheduled scanning is set up, but nothing runs it in this environment yet, so no scheduled scan will happen.")).toBeVisible();
    await expect(page.getByText("Email delivery is not switched on, so it appears only here.")).toBeVisible();
    await page.screenshot({ path: path.join(shots, "autopilot-desktop.png"), fullPage: true });

    await page.getByRole("button", { name: "Pause" }).click();
    await expect(page.getByText(/Paused: Paused by you/)).toBeVisible();
    await expect(page.getByText("Scheduled scanning is paused: Paused by you")).toBeVisible();
    await page.getByRole("button", { name: "Resume" }).click();
    await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
    await expectAccessible(page, "autopilot (on)");

    // Control center: everything starts OFF, each switch is independent, blocked attempts are explained, and nothing is ever sent for real.
    await expect(page.getByText(/Live sending does not exist in this release/)).toBeVisible();
    for (const t of ["Research businesses", "Prepare drafts", "Send approved drafts", "Prepare follow-ups"]) await expect(page.getByLabel(`${t}: off`)).toBeVisible();
    await expect(page.getByText("No drafts yet.")).toBeVisible();
    await expect(page.getByText("Nothing has been attempted yet.")).toBeVisible();
    await page.getByLabel("Prepare drafts: off").click();
    await expect(page.getByRole("status").filter({ hasText: "Saved." }).last()).toBeVisible();
    await page.reload();
    await expect(page.getByLabel("Prepare drafts: on")).toBeChecked();
    await expect(page.getByLabel("Send approved drafts: off")).toBeVisible();   // turning one on did not turn on another
    await page.getByLabel("Drafts prepared per day").fill("5");
    await page.getByRole("button", { name: "Save limits" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Saved." }).last()).toBeVisible();
    await page.getByLabel("Business").first().selectOption({ index: 0 }).catch(() => undefined);
    const prepare = page.getByRole("button", { name: "Prepare draft" });
    if (await prepare.isVisible()) {
      await prepare.click();
      await expect(page.getByText(/No customer category is approved/).first()).toBeVisible();   // fails closed, says why
      await page.reload();
      await expect(page.getByText(/No customer category is approved/).first()).toBeVisible();   // and the refusal is in the history
    }
    await page.screenshot({ path: path.join(shots, "autopilot-controls-desktop.png"), fullPage: true });
    await expectAccessible(page, "autopilot (controls)");

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(url);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    await page.screenshot({ path: path.join(shots, "autopilot-mobile.png"), fullPage: true });
    await expectAccessible(page, "autopilot (mobile)");
  });
});
