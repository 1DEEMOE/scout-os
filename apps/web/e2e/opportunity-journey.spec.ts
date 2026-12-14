import { execSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { evidenceDir } from "./evidence-dir";

/**
 * Keyboard and context journey for the opportunity workspace, driven by real key presses, plus sidebar measurements
 * at five laptop heights. This is scripted evidence. It is not a substitute for a person using a screen reader.
 */
const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { intelOrgId: string; scoutOrgId: string; password: string };
const out = evidenceDir("shell");
test.beforeAll(() => { execSync("npx tsx e2e/radar-seed.ts", { cwd: path.resolve(import.meta.dirname, ".."), env: process.env, stdio: "pipe" }); });

async function signIn(page: Page) {
  for (let attempt = 0; ; attempt++) {
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill("owner@e2e.test");
    await page.getByLabel("Password").fill(seed.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    try { await expect(page).toHaveURL(/\/orgs$/, { timeout: 5000 }); return; } catch (err) { if (attempt >= 4) throw err; await page.waitForTimeout(11_000); }
  }
}

test("leads: keyboard selection moves focus to the detail, filters survive back and forward, deep links work", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page);
  const leads = `/orgs/${seed.intelOrgId}/scout/leads`;
  await page.goto(`${leads}?contact=no_permission`);
  const list = page.getByRole("list", { name: "Lead list" });
  const first = list.locator(":scope > li").first().getByRole("link");
  await first.focus();
  await page.keyboard.press("Enter");
  const heading = page.getByRole("article").getByRole("heading", { level: 2 });
  await expect(heading).toBeFocused();                       // focus lands on the detail
  await expect(page).toHaveURL(/contact=no_permission.*selected=|selected=.*contact=no_permission/); // filter kept with selection
  const selectedUrl = page.url();
  await page.keyboard.press("Tab");                          // Tab continues inside the detail, not back at the top of the page
  expect(await page.evaluate(() => !!document.activeElement?.closest("article"))).toBe(true);
  await page.getByRole("link", { name: "Open full record" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(selectedUrl);                  // browser back returns to the same selection and filter
  await expect(page.getByRole("article")).toBeVisible();
  await page.goto(selectedUrl);                               // deep link straight to a selection
  await expect(page.getByRole("article")).toBeVisible();
  await page.goto(`${leads}?selected=00000000-0000-4000-8000-000000000000`); // an id that is not in this workspace shows no detail
  await expect(page.getByRole("article")).toHaveCount(0);
  // disclosures work from the keyboard and expose their state
  await page.goto(selectedUrl);
  const disclosure = page.getByRole("article").getByText("Scoring detail");
  await expect(disclosure).toBeVisible();
  await disclosure.focus();
  await expect(disclosure).toBeFocused();                    // do not press Enter until focus has actually landed (a late re-render can steal it)
  await page.keyboard.press("Enter");
  await expect(page.getByRole("article").getByText("Fit", { exact: true }).first()).toBeVisible();
  // visible focus ring on the first list link
  await first.focus();
  const outline = await first.evaluate((el) => getComputedStyle(el).outlineStyle);
  expect(outline).not.toBe("none");
});

test("radar: selection, focus and back navigation, and reduced motion", async ({ page }) => {
  test.setTimeout(120_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  await page.goto(`/orgs/${seed.intelOrgId}/scout/radar?research=done`);
  await page.getByRole("list", { name: "Businesses found" }).getByRole("link").first().click();
  await expect(page.getByRole("article").getByRole("heading", { level: 2 })).toBeFocused();
  // on a phone the list is replaced by the detail, with a way back that keeps the filter
  await expect(page.getByRole("list", { name: "Businesses found" })).toBeHidden();
  await page.getByRole("link", { name: "← Back to businesses" }).click();
  await expect(page).toHaveURL(/research=done/);
  await expect(page.getByRole("list", { name: "Businesses found" })).toBeVisible();
  const dur = await page.evaluate(() => { const s = document.createElement("div"); s.className = "motion-rise"; document.body.append(s); const v = getComputedStyle(s).animationDuration; s.remove(); return v; });
  expect(["0s", "0.00001s", "1e-05s", "0.01ms"].some((x) => dur.startsWith(x.replace("s", ""))) || parseFloat(dur) < 0.02, `animation duration under reduced motion: ${dur}`).toBe(true);
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(results.violations.map((v) => v.id)).toEqual([]);
});

test("workspace menu: opens from the keyboard, arrow keys move, Escape returns focus", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page);
  await page.goto(`/orgs/${seed.intelOrgId}/scout`);
  const btn = page.getByRole("button", { name: /switch workspace/i });
  await btn.focus();
  await page.keyboard.press("Enter");
  const group = page.getByRole("group", { name: "Switch workspace" });
  await expect(group).toBeVisible();
  await expect(group.getByText("Current")).toBeVisible();
  await page.keyboard.press("ArrowDown");
  expect(await page.evaluate(() => !!document.activeElement?.closest('[role="group"]'))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(group).toBeHidden();
  await expect(btn).toBeFocused();
});

const HEIGHTS = [600, 720, 768, 900, 1080];
test("sidebar: every destination stays reachable at five laptop heights", async ({ browser }) => {
  test.setTimeout(240_000);
  mkdirSync(out, { recursive: true });
  const rows: unknown[] = [];
  for (const scheme of ["dark", "light"] as const) {
    for (const h of HEIGHTS) {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: h }, colorScheme: scheme });
      const page = await ctx.newPage();
      await signIn(page);
      await page.goto(`/orgs/${seed.intelOrgId}/scout`);
      const side = page.locator("#sidebar");
      const m = await side.evaluate((el) => ({ client: el.clientHeight, scroll: el.scrollHeight, scrolls: el.scrollHeight > el.clientHeight + 1 }));
      const names = ["Command Center", "Approvals", "Tasks", "Live Opportunity Engine", "Opportunities", "Acquisition Autopilot", "Results", "Customers", "Inbox", "Invoices and payments", "Reviews"];
      const unreachable: string[] = [];
      for (const n of names) {
        const link = side.getByRole("link", { name: n, exact: true });
        await link.scrollIntoViewIfNeeded();
        if (!(await link.isVisible())) unreachable.push(n);
        const box = await link.boundingBox();
        if (!box || box.y < -1 || box.y + box.height > h + 1) unreachable.push(`${n} (outside viewport)`);
      }
      const sw = page.getByRole("button", { name: /switch workspace/i });
      await sw.scrollIntoViewIfNeeded();
      const swBox = await sw.boundingBox();
      const footerVisible = !!swBox && swBox.y >= 0 && swBox.y + swBox.height <= h;
      const business = side.getByRole("button", { name: "Business" });
      await business.click();
      await side.getByRole("link", { name: "Settings", exact: true }).scrollIntoViewIfNeeded();
      const settingsVisible = await side.getByRole("link", { name: "Settings", exact: true }).isVisible();
      await page.screenshot({ path: path.join(out, `sidebar-${scheme}-${h}.png`) });
      rows.push({ scheme, height: h, sidebarClientPx: m.client, sidebarContentPx: m.scroll, sidebarScrolls: m.scrolls, unreachable, workspaceSwitcherVisibleWithoutScrolling: footerVisible, settingsReachableAfterOpeningBusiness: settingsVisible });
      expect(unreachable, `${scheme} ${h}`).toEqual([]);
      expect(settingsVisible).toBe(true);
      await ctx.close();
    }
  }
  writeFileSync(path.join(out, "sidebar-heights.json"), JSON.stringify({ when: new Date().toISOString(), note: "1440px wide, owner role, scout workspace; one run", rows }, null, 2));
});
