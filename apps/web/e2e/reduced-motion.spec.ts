import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { evidenceDir } from "./evidence-dir";

/** prefers-reduced-motion: reduce. After load, no animation may be running that is infinite or longer than 100 ms; transitions must be effectively instant. */
const root = path.resolve(import.meta.dirname, "..");
const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { scoutOrgId: string; intelOrgId: string; password: string };
const env = { ...process.env, DATABASE_URL: process.env.E2E_DATABASE_URL ?? "postgres://app_user:app_dev_pw@localhost:5432/wos_e2e" };
const run = (file: string, ...args: string[]) => execFileSync("npx", ["tsx", `e2e/${file}`, ...args], { cwd: root, env, stdio: "pipe" });
const out = evidenceDir("reduced-motion");
const PAGES: [string, string, string][] = [
  ["command-center", seed.intelOrgId, ""], ["radar", seed.intelOrgId, "/scout/radar"], ["autopilot", seed.intelOrgId, "/scout/autopilot"], ["approvals", seed.intelOrgId, "/approvals"],
  ["results", seed.scoutOrgId, "/scout/results"], ["settings", seed.scoutOrgId, "/settings"], ["billing", seed.scoutOrgId, "/billing"],
];
async function signIn(page: Page) {
  for (let attempt = 0; ; attempt++) {
    await page.goto("/sign-in"); await page.getByLabel("Email").fill("owner@e2e.test"); await page.getByLabel("Password").fill(seed.password); await page.getByRole("button", { name: "Sign in" }).click();
    try { await expect(page).toHaveURL(/\/orgs$/, { timeout: 5000 }); return; } catch (err) { if (attempt >= 5) throw err; await page.waitForTimeout(11_000); }
  }
}
test.beforeAll(() => { run("radar-seed.ts"); mkdirSync(out, { recursive: true }); });

test("reduced motion removes long and looping motion", async ({ page }) => {
  test.setTimeout(240_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signIn(page);
  const rows: Record<string, unknown>[] = [];
  for (const vp of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(vp);
    for (const [name, org, p] of PAGES) {
      await page.goto(`/orgs/${org}${p}`, { waitUntil: "networkidle" });
      await page.waitForTimeout(400);
      const r = await page.evaluate(() => {
        const running = document.getAnimations().filter((a) => a.playState === "running").map((a) => {
          const t = a.effect?.getComputedTiming(); const target = (a.effect as KeyframeEffect | null)?.target as Element | null;
          return { name: (a as CSSAnimation).animationName ?? (a as CSSTransition).transitionProperty ?? "script", dur: Number(t?.duration ?? 0), iter: t?.iterations ?? 1, el: target ? target.tagName.toLowerCase() + (target.className && typeof target.className === "string" ? "." + target.className.split(" ")[0] : "") : "?" };
        });
        return { bad: running.filter((a) => a.iter === Infinity || a.dur > 100) };
      });
      rows.push({ page: name, viewport: vp.width, longOrLooping: r.bad });
    }
  }
  // Mobile "More" sheet motion
  await page.goto(`/orgs/${seed.intelOrgId}`, { waitUntil: "networkidle" });
  const more = page.getByRole("button", { name: /^More/ }).first();
  if (await more.isVisible().catch(() => false)) { await more.click(); await page.waitForTimeout(150);
    const sheet = await page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running" && Number(a.effect?.getComputedTiming().duration ?? 0) > 100).length);
    rows.push({ page: "more-sheet", viewport: 390, longOrLooping: sheet });
  }
  writeFileSync(path.join(out, "reduced-motion.json"), JSON.stringify({ when: new Date().toISOString(), rows }, null, 1));
  expect(rows.filter((r) => (Array.isArray(r.longOrLooping) ? r.longOrLooping.length : r.longOrLooping) as number)).toEqual([]);
});
