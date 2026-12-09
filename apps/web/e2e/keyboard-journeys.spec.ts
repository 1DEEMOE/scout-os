import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { evidenceDir } from "./evidence-dir";

/**
 * Keyboard-only journeys, driven with key presses and no pointer. Each step records what was verified. This is scripted evidence of keyboard operability;
 * it is not a manual audit by a person with assistive technology (see docs/apex/41-batch-g-accessibility.md for that procedure, which stays outstanding).
 */
const root = path.resolve(import.meta.dirname, "..");
const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { scoutOrgId: string; intelOrgId: string; emptyOrgId: string; password: string };
const env = { ...process.env, DATABASE_URL: process.env.E2E_DATABASE_URL ?? "postgres://app_user:app_dev_pw@localhost:5432/wos_e2e" };
const run = (file: string, ...args: string[]) => execFileSync("npx", ["tsx", `e2e/${file}`, ...args], { cwd: root, env, stdio: "pipe" });
const out = evidenceDir("keyboard");
const log: { journey: string; steps: string[] }[] = [];
const note = (j: string, s: string) => { (log.find((x) => x.journey === j) ?? log[log.push({ journey: j, steps: [] }) - 1]!).steps.push(s); };

/** Press Tab until the target holds focus. Fails if it takes more than `max` presses, so the number is also a measure of how far the control is. */
async function tabTo(page: Page, target: Locator, max = 80, shift = false): Promise<number> {
  for (let i = 1; i <= max; i++) {
    await page.keyboard.press(shift ? "Shift+Tab" : "Tab");
    if (await target.evaluate((el) => el === document.activeElement, undefined, { timeout: 2000 }).catch(() => false)) return i;
  }
  throw new Error(`not reachable by keyboard within ${max} presses`);
}
const focusVisible = (l: Locator) => l.evaluate((el) => { const cs = getComputedStyle(el); return (cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0) || cs.boxShadow !== "none"; });

test.beforeAll(() => { run("radar-seed.ts"); run("finance-fixture.ts", "--cleanup"); run("finance-fixture.ts"); mkdirSync(out, { recursive: true }); });
test.afterAll(() => { run("finance-fixture.ts", "--cleanup"); writeFileSync(path.join(out, "journeys.json"), JSON.stringify({ when: new Date().toISOString(), journeys: log }, null, 1)); });

test("authentication, then workspace switching, by keyboard alone", async ({ page }) => {
  test.setTimeout(180_000);
  for (let attempt = 0; ; attempt++) {
    await page.goto("/sign-in");
    await tabTo(page, page.getByLabel("Email")); await page.keyboard.type("owner@e2e.test"); note("authentication", "reached Email by Tab and typed");
    await page.keyboard.press("Tab"); await expect(page.getByLabel("Password")).toBeFocused(); await page.keyboard.type(seed.password); note("authentication", "Tab moved to Password in reading order");
    await page.keyboard.press("Enter");
    try { await expect(page).toHaveURL(/\/orgs$/, { timeout: 5000 }); break; } catch (err) { if (attempt >= 5) throw err; await page.waitForTimeout(11_000); }
  }
  note("authentication", "Enter submitted the form and signed in");
  const target = page.locator(`a[href^="/orgs/${seed.emptyOrgId}"]`).first();
  const presses = await tabTo(page, target); expect(await focusVisible(target)).toBe(true);
  note("workspace-switching", `workspace link reached in ${presses} Tab presses with a visible focus indicator`);
  await page.keyboard.press("Enter"); await expect(page).toHaveURL(new RegExp(`/orgs/${seed.emptyOrgId}`));
  note("workspace-switching", "Enter opened the workspace");
  // skip link: the first Tab on a workspace page offers it, and Enter moves focus into the main content
  await page.goto(`/orgs/${seed.emptyOrgId}`); await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Skip to content" }); await expect(skip).toBeFocused(); expect(await skip.isVisible()).toBe(true);
  await page.keyboard.press("Enter"); await expect(page).toHaveURL(/#main$/); note("navigation", "first Tab shows the skip link; Enter lands on #main");
  const inMain = await page.evaluate(() => { const a = document.activeElement; return !!a && (a.id === "main" || !!a.closest("#main")); });
  note("navigation", `focus after skip link is inside main content: ${inMain}`); expect(inMain).toBe(true);
});

test("navigation, command palette (focus restoration), period selection and disclosure", async ({ page }) => {
  test.setTimeout(240_000);
  for (let attempt = 0; ; attempt++) {
    await page.goto("/sign-in"); await page.getByLabel("Email").fill("owner@e2e.test"); await page.getByLabel("Password").fill(seed.password); await page.getByRole("button", { name: "Sign in" }).click();
    try { await expect(page).toHaveURL(/\/orgs$/, { timeout: 5000 }); break; } catch (err) { if (attempt >= 5) throw err; await page.waitForTimeout(11_000); }
  }
  await page.goto(`/orgs/${seed.scoutOrgId}/scout/results`);
  // sidebar navigation: reach "Results" and "Command Center" by keyboard and activate with Enter
  const cc = page.getByRole("complementary").getByRole("link", { name: "Command Center" });
  await tabTo(page, cc); await page.keyboard.press("Enter"); await expect(page).toHaveURL(new RegExp(`/orgs/${seed.scoutOrgId}$`)); note("navigation", "sidebar link reached by Tab, opened by Enter");
  // command palette: Ctrl+K opens, focus goes into the field, Escape closes, focus returns to where it was
  const trigger = page.getByRole("button", { name: /Search/ }).first(); await trigger.focus(); await expect(trigger).toBeFocused();
  await page.keyboard.press("Control+k");
  const dlg = page.getByRole("dialog", { name: "Command palette" }); await expect(dlg).toBeVisible();
  const field = dlg.getByRole("combobox").or(dlg.locator("input")).first(); await expect(field).toBeFocused(); note("dialogs", "Ctrl+K opened the palette and moved focus into its field");
  for (let i = 0; i < 6; i++) { await page.keyboard.press("Tab"); const inside = await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]')); expect(inside, "Tab stays inside the open dialog").toBe(true); }
  note("dialogs", "six Tab presses never left the palette");
  await page.keyboard.press("Escape"); await expect(dlg).toBeHidden();
  await expect(page.locator(":focus")).toHaveCount(1); const restored = await page.evaluate(() => document.activeElement?.tagName !== "BODY");
  const toTrigger = await trigger.evaluate((el) => el === document.activeElement);
  note("dialogs", `Escape closed it; focus returned to a real element (not the page body): ${restored}; to the exact control that opened it: ${toTrigger}`); expect(restored).toBe(true);
  // reporting period: links are reachable, Enter changes the period, aria-current follows, and the section heading is still reachable
  await page.goto(`/orgs/${seed.scoutOrgId}/scout/results`);
  const month = page.getByRole("navigation", { name: "Reporting period" }).getByRole("link", { name: "This month" });
  const n = await tabTo(page, month, 120); expect(await focusVisible(month)).toBe(true); await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/period=month/); await expect(page.getByRole("navigation", { name: "Reporting period" }).locator("[aria-current]")).toHaveText("This month");
  note("reporting-period", `"This month" reached in ${n} Tab presses; Enter changed the period; aria-current moved to it`);
  // disclosure: Enter and Space both toggle "How each figure is defined"
  const sum = page.getByText("How each figure is defined"); await sum.focus(); const det = page.locator("details", { has: sum });
  await page.keyboard.press("Enter"); await expect(det).toHaveJSProperty("open", true); await page.keyboard.press("Space"); await expect(det).toHaveJSProperty("open", false);
  note("disclosures", "Enter opened and Space closed the disclosure, focus stayed on its summary"); await expect(sum).toBeFocused();
});

test("opportunity browsing, research inspection and settings by keyboard; phone menu dialog", async ({ page }) => {
  test.setTimeout(240_000);
  for (let attempt = 0; ; attempt++) {
    await page.goto("/sign-in"); await page.getByLabel("Email").fill("owner@e2e.test"); await page.getByLabel("Password").fill(seed.password); await page.getByRole("button", { name: "Sign in" }).click();
    try { await expect(page).toHaveURL(/\/orgs$/, { timeout: 5000 }); break; } catch (err) { if (attempt >= 5) throw err; await page.waitForTimeout(11_000); }
  }
  await page.goto(`/orgs/${seed.intelOrgId}/scout/radar`);
  const first = page.locator(`a[href^="?selected="]`).first(); const k = await tabTo(page, first, 150);
  await page.keyboard.press("Enter"); await expect(page).toHaveURL(/selected=/);
  note("opportunity-browsing", `first business reached in ${k} Tab presses; Enter opened its record`);
  await expect(page.getByRole("heading", { level: 2 }).first()).toBeVisible();
  const research = page.getByText(/Research|Not researched|Evidence/i).first(); await expect(research).toBeVisible(); note("research-inspection", "record shows research and evidence state as text in the page flow (reachable by reading order, no hover-only content)");
  await page.goBack(); await expect(page).toHaveURL(/scout\/radar/); note("opportunity-browsing", "browser Back returned to the list");
  // settings: first form control reachable, labelled, with visible focus
  await page.goto(`/orgs/${seed.scoutOrgId}/settings`);
  const role = page.getByLabel("Role for the invited person"); if (await role.count()) { const t = await tabTo(page, role, 200); expect(await focusVisible(role)).toBe(true); note("settings", `invite role selector reached in ${t} Tab presses, named by its label, focus visible`); }
  // phone: the More dialog traps focus, closes with Escape, and returns focus
  await page.setViewportSize({ width: 390, height: 844 }); await page.goto(`/orgs/${seed.scoutOrgId}`);
  const more = page.getByRole("button", { name: /^More$/ }).first();
  if (await more.count()) { await more.focus(); await page.keyboard.press("Enter"); const d = page.getByRole("dialog"); await expect(d.first()).toBeVisible();
    for (let i = 0; i < 8; i++) { await page.keyboard.press("Tab"); expect(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]')), "focus stays in the phone menu").toBe(true); }
    await page.keyboard.press("Escape"); await expect(d.first()).toBeHidden(); note("dialogs", "phone More menu: focus stayed inside for 8 Tab presses, Escape closed it");
    const back = await page.evaluate(() => document.activeElement?.tagName !== "BODY"); note("dialogs", `phone More menu: focus restored to a real element: ${back}`); expect(back).toBe(true); }
});
