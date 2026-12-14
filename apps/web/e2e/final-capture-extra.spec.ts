import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { evidenceDir } from "./evidence-dir";

/** Batch G supplementary native-resolution captures (device scale 1, synthetic data): record, research, populated Autopilot drafts, restricted communication, workspace list, phone More sheet, command palette. Run only with FINAL_LABEL. */
const label = process.env.FINAL_LABEL;
test.skip(!label, "evidence capture: set FINAL_LABEL");
const root = path.resolve(import.meta.dirname, "..");
const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { scoutOrgId: string; intelOrgId: string; password: string };
const env = { ...process.env, DATABASE_URL: process.env.E2E_DATABASE_URL ?? "postgres://app_user:app_dev_pw@localhost:5432/wos_e2e" };
const run = (file: string, ...args: string[]) => execFileSync("npx", ["tsx", `e2e/${file}`, ...args], { cwd: root, env, stdio: "pipe" });
const out = path.join(evidenceDir("final"), label ?? "none");
async function signIn(page: Page, email: string) {
  for (let attempt = 0; ; attempt++) {
    await page.goto("/sign-in"); await page.getByLabel("Email").fill(email); await page.getByLabel("Password").fill(seed.password); await page.getByRole("button", { name: "Sign in" }).click();
    try { await expect(page).toHaveURL(/\/orgs$/, { timeout: 5000 }); return; } catch (err) { if (attempt >= 5) throw err; await page.waitForTimeout(11_000); }
  }
}
test.beforeAll(() => { run("radar-seed.ts"); run("finance-fixture.ts", "--cleanup"); run("finance-fixture.ts"); run("autopilot-fixture.ts", "--cleanup"); run("autopilot-fixture.ts"); mkdirSync(out, { recursive: true }); });
test.afterAll(() => { run("autopilot-fixture.ts", "--cleanup"); run("finance-fixture.ts", "--cleanup"); });

test("extra captures", async ({ browser }) => {
  test.setTimeout(900_000);
  for (const theme of ["dark", "light"] as const) for (const [vp, size] of [["desktop", { width: 1440, height: 900 }], ["mobile", { width: 390, height: 844 }]] as const) {
    const ctx = await browser.newContext({ viewport: size, colorScheme: theme, deviceScaleFactor: 1 });
    const page = await ctx.newPage(); await signIn(page, "owner@e2e.test");
    const shot = (n: string, full = true) => page.screenshot({ path: path.join(out, `${theme}-${vp}-${n}.png`), fullPage: full });
    await page.goto(`/orgs/${seed.intelOrgId}/scout/radar?research=done`, { waitUntil: "networkidle" });
    await page.getByRole("list", { name: "Businesses found" }).getByRole("link").first().click(); await page.getByRole("article").waitFor();
    await page.getByRole("article").getByText("Evidence and what we do not know").click();
    await shot("record-with-research");
    await page.goto(`/orgs/${seed.scoutOrgId}/scout/autopilot`, { waitUntil: "networkidle" }); await shot("autopilot-populated-drafts");
    await page.goto("/orgs", { waitUntil: "networkidle" }); await shot("workspace-list");
    await page.goto(`/orgs/${seed.scoutOrgId}/scout/results?period=month`, { waitUntil: "networkidle" }); await shot("results-viewport-first-screen", false);
    if (vp === "mobile") { await page.goto(`/orgs/${seed.scoutOrgId}`, { waitUntil: "networkidle" }); await page.getByRole("button", { name: /^More/ }).first().click(); await page.waitForTimeout(400); await shot("more-sheet-workspace-switch", false); }
    else { await page.goto(`/orgs/${seed.scoutOrgId}`, { waitUntil: "networkidle" }); await page.keyboard.press("Control+k"); await page.waitForTimeout(400); await shot("command-palette", false); }
    await ctx.close();
  }
  const v = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "dark", deviceScaleFactor: 1 }); const vp = await v.newPage(); await signIn(vp, "viewer@e2e.test");
  await vp.goto(`/orgs/${seed.scoutOrgId}/scout/autopilot`, { waitUntil: "networkidle" }); await vp.screenshot({ path: path.join(out, "dark-desktop-viewer-autopilot-drafts-restricted.png"), fullPage: true });
  await v.close();
});
