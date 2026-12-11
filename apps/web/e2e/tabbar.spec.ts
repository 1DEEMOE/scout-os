import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";

/** Phone tab bar: every single-word tab label stays on one line (no mid-word breaks) and no tab is clipped, from 320 to 430 px wide. */
const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { intelOrgId: string; password: string };
test("tab labels never break mid-word and never clip", async ({ page }) => {
  test.setTimeout(120_000);
  for (let attempt = 0; ; attempt++) {
    await page.goto("/sign-in"); await page.getByLabel("Email").fill("owner@e2e.test"); await page.getByLabel("Password").fill(seed.password); await page.getByRole("button", { name: "Sign in" }).click();
    try { await expect(page).toHaveURL(/\/orgs$/, { timeout: 5000 }); break; } catch (err) { if (attempt >= 5) throw err; await page.waitForTimeout(11_000); }
  }
  const bad: string[] = [];
  for (const w of [320, 360, 375, 390, 430]) {
    await page.setViewportSize({ width: w, height: 800 });
    await page.goto(`/orgs/${seed.intelOrgId}`, { waitUntil: "networkidle" });
    const r = await page.evaluate(() => [...document.querySelectorAll("nav[aria-label='Primary'] a")].map((a) => {
      const range = document.createRange(); const node = [...a.childNodes].find((n) => n.nodeType === 3 && (n.textContent ?? "").trim()) as Text; range.selectNodeContents(node);
      const lines = new Set([...range.getClientRects()].map((x) => Math.round(x.top))).size; const b = a.getBoundingClientRect();
      return { label: (node.textContent ?? "").trim(), lines, clipped: b.right > innerWidth + 0.5 || b.left < -0.5, wider: node.parentElement!.scrollWidth > (a as HTMLElement).clientWidth + 1, tw: Math.round(range.getBoundingClientRect().width), cw: Math.round((a as HTMLElement).clientWidth) };
    }));
    for (const t of r) if ((!t.label.includes(" ") && t.lines > 1) || t.clipped || t.wider) bad.push(`${w}px ${t.label}: lines ${t.lines} clipped ${t.clipped} wider ${t.wider} (text ${t.tw}px in a ${t.cw}px tab)`);
  }
  expect(bad).toEqual([]);
});
