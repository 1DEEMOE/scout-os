import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { evidenceDir } from "./evidence-dir";

/**
 * G5 responsive edge cases at phone, tablet and desktop widths.
 *  A. Real states: empty workspace, restricted viewer, expired approval, multi-filter list, unavailable capabilities, large financial fixture, missing financial data.
 *  B. Text-stress by substitution on the real rendered pages: every short text is doubled in length (the pseudo-localisation technique), the first business name and the
 *     record heading become one 130-character unbroken word, money becomes a 15-digit amount, and the workspace name becomes a 140-character name.
 *     This tests how the layout copes with long values. It does not prove those values are accepted by the product's validation.
 * Pass criteria: no page-level horizontal overflow, no control outside the viewport, no money figure truncated. Truncated text is recorded as a finding.
 */
const root = path.resolve(import.meta.dirname, "..");
const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { scoutOrgId: string; emptyOrgId: string; password: string };
const env = { ...process.env, DATABASE_URL: process.env.E2E_DATABASE_URL ?? "postgres://app_user:app_dev_pw@localhost:5432/wos_e2e" };
const run = (file: string, ...args: string[]) => execFileSync("npx", ["tsx", `e2e/${file}`, ...args], { cwd: root, env, stdio: "pipe" });
const out = evidenceDir("edge-cases");
const VPS = [{ name: "phone", width: 390, height: 844 }, { name: "tablet", width: 768, height: 1024 }, { name: "desktop", width: 1280, height: 800 }];
const sc = `/orgs/${seed.scoutOrgId}`, em = `/orgs/${seed.emptyOrgId}`;
const REAL: [string, string, string][] = [
  ["empty-command-center", "owner", em], ["empty-radar", "owner", `${em}/scout/radar`], ["empty-results-missing-financials", "owner", `${em}/scout/results`], ["empty-autopilot", "owner", `${em}/scout/autopilot`],
  ["multi-filter-radar", "owner", `${sc}/scout/radar?q=a&category=Taxi%20service&show=new&research=done`], ["radar-no-match", "owner", `${sc}/scout/radar?q=zzzz`],
  ["expired-and-test-drafts", "owner", `${sc}/scout/autopilot`], ["financial-fixture-large-values", "owner", `${sc}/scout/results?period=all`],
  ["restricted-viewer-radar", "viewer", `${sc}/scout/radar`], ["restricted-viewer-settings", "viewer", `${sc}/settings`], ["unavailable-capabilities-radar", "owner", `${sc}/scout/radar`],
];
const STRESS: [string, string][] = [["command-center", sc], ["radar-list", `${sc}/scout/radar`], ["autopilot", `${sc}/scout/autopilot`], ["results", `${sc}/scout/results?period=all`], ["settings", `${sc}/settings`], ["billing", `${sc}/billing`]];

async function signIn(page: Page, email: string) {
  for (let attempt = 0; ; attempt++) {
    await page.goto("/sign-in"); await page.getByLabel("Email").fill(`${email}@e2e.test`); await page.getByLabel("Password").fill(seed.password); await page.getByRole("button", { name: "Sign in" }).click();
    try { await expect(page).toHaveURL(/\/orgs$/, { timeout: 5000 }); return; } catch (err) { if (attempt >= 5) throw err; await page.waitForTimeout(11_000); }
  }
}
const measure = (page: Page) => page.evaluate(() => {
  const vis = (el: Element) => { const b = el.getBoundingClientRect(); const cs = getComputedStyle(el); return b.width > 0 && b.height > 0 && cs.visibility !== "hidden" && cs.display !== "none"; };
  const outside = [...document.querySelectorAll("button, a[href], input:not([type=hidden]), select, textarea, summary")].filter(vis).filter((el) => !el.closest("[class*='overflow-x-auto']")).filter((el) => { const b = el.getBoundingClientRect(); return b.right > innerWidth + 1 || b.left < -1; }).map((el) => `${el.tagName.toLowerCase()} "${(el.textContent ?? "").trim().slice(0, 30)}"`);
  const truncated = [...document.querySelectorAll("main *, #sidebar *, header *")].filter(vis).filter((el) => { const cs = getComputedStyle(el); return (cs.overflowX === "hidden" || cs.overflowX === "clip" || cs.textOverflow === "ellipsis") && el.scrollWidth > el.clientWidth + 1 && (el.textContent ?? "").trim().length > 0; }).map((el) => ({ text: (el.textContent ?? "").trim().slice(0, 40), money: /\$\s?[\d,]{6,}/.test(el.textContent ?? ""), hasTitle: !!el.getAttribute("title") || !!el.closest("[title]") }));
  const wide = [...document.querySelectorAll("main *, #sidebar *, header *, nav *")].filter(vis).filter((el) => !el.closest("[class*='overflow-x-auto']")).filter((el) => el.getBoundingClientRect().right > innerWidth + 1).slice(0, 5).map((el) => `${el.tagName.toLowerCase()}.${String(el.className).split(" ").slice(0, 3).join(".")} "${(el.textContent ?? "").trim().slice(0, 24)}"`);
  return { wide, overflowX: document.documentElement.scrollWidth > innerWidth + 1, scrollW: document.documentElement.scrollWidth, outside: outside.slice(0, 6), truncated: truncated.slice(0, 6), moneyTruncated: truncated.some((t) => t.money) };
});
test.beforeAll(() => { run("radar-seed.ts"); run("finance-fixture.ts", "--cleanup"); run("finance-fixture.ts"); run("autopilot-fixture.ts", "--cleanup"); run("autopilot-fixture.ts"); mkdirSync(out, { recursive: true }); });
test.afterAll(() => { run("autopilot-fixture.ts", "--cleanup"); run("finance-fixture.ts", "--cleanup"); });

test("A. real edge states at phone, tablet and desktop", async ({ browser }) => {
  test.setTimeout(400_000);
  const rows: Record<string, unknown>[] = [];
  for (const who of ["owner", "viewer"]) {
    const ctx = await browser.newContext(); const page = await ctx.newPage(); await signIn(page, who);
    for (const [name, , url] of REAL.filter((r) => r[1] === who)) for (const vp of VPS) {
      await page.setViewportSize({ width: vp.width, height: vp.height }); await page.goto(url, { waitUntil: "networkidle" });
      const m = await measure(page);
      rows.push({ state: name, viewport: vp.name, ...m });
    }
    await ctx.close();
  }
  writeFileSync(path.join(out, "real-states.json"), JSON.stringify({ when: new Date().toISOString(), rows }, null, 1));
  expect(rows.filter((r) => r.overflowX || (r.outside as string[]).length || r.moneyTruncated).map((r) => JSON.stringify(r))).toEqual([]);
});

test("B. text stress on real pages", async ({ browser }) => {
  test.setTimeout(400_000);
  const ctx = await browser.newContext(); const page = await ctx.newPage(); await signIn(page, "owner");
  const rows: Record<string, unknown>[] = [];
  const LONG_WORD = "Atlanta-Metropolitan-Commercial-Fleet-Windshield-Replacement-and-Repair-Holdings-International-Incorporated-LLC-Division-7";
  const LONG_ORG = "The Peachtree Corridor Commercial Automotive Glass Replacement and Mobile Repair Services Group of Georgia, Incorporated (Southeast Region)";
  for (const [name, url] of STRESS) for (const vp of VPS) {
    await page.setViewportSize({ width: vp.width, height: vp.height }); await page.goto(url, { waitUntil: "networkidle" });
    await page.evaluate(({ LONG_WORD, LONG_ORG }) => {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); const nodes: Text[] = [];
      while (walker.nextNode()) nodes.push(walker.currentNode as Text);
      let first = true;
      for (const n of nodes) {
        const t = n.nodeValue ?? ""; const p = n.parentElement; if (!p || /SCRIPT|STYLE|NOSCRIPT/.test(p.tagName) || p.closest("[aria-hidden='true']")) continue;
        const s = t.trim(); if (s.length < 4) continue;
        if (/^\$[\d,]+(\.\d+)?$/.test(s)) { n.nodeValue = "$987,654,321,098.76"; continue; }
        if (p.closest("#sidebar, header") && s.length > 8 && /workspace|Ascend|synthetic|Scout|Intel|E2E/i.test(s)) { n.nodeValue = LONG_ORG; continue; }
        if (first && p.closest("li a")) { n.nodeValue = LONG_WORD; first = false; continue; }
        if (/^H[1-3]$/.test(p.tagName) && p.id === "biz-title") { n.nodeValue = LONG_WORD; continue; }
        n.nodeValue = `${s} ${s}`;
      }
    }, { LONG_WORD, LONG_ORG });
    const m = await measure(page);
    rows.push({ page: name, viewport: vp.name, ...m });
  }
  // the record (opened from the list) with a long name and long research text
  for (const vp of VPS) {
    await page.setViewportSize({ width: vp.width, height: vp.height }); await page.goto(`${sc}/scout/radar`, { waitUntil: "networkidle" });
    await page.getByRole("list", { name: "Businesses found" }).getByRole("link").first().click();
    await page.getByRole("article").waitFor();
    await page.evaluate((LONG_WORD) => {
      const art = document.querySelector("article")!;
      art.querySelectorAll("details").forEach((d) => { (d as HTMLDetailsElement).open = true; });
      const walker = document.createTreeWalker(art, NodeFilter.SHOW_TEXT); const nodes: Text[] = [];
      while (walker.nextNode()) nodes.push(walker.currentNode as Text);
      for (const n of nodes) { const s = (n.nodeValue ?? "").trim(); if (s.length < 4) continue; n.nodeValue = n.parentElement?.id === "biz-title" ? LONG_WORD : `${s} ${s} ${s}`; }
    }, LONG_WORD);
    const m = await measure(page);
    rows.push({ page: "radar-record-long-text", viewport: vp.name, ...m });
    if (vp.name === "phone") await page.screenshot({ path: path.join(out, "radar-record-long-text-phone.png"), fullPage: true });
  }
  writeFileSync(path.join(out, "text-stress.json"), JSON.stringify({ when: new Date().toISOString(), method: "DOM text substitution on rendered pages; layout stress only", rows }, null, 1));
  expect(rows.filter((r) => r.overflowX || (r.outside as string[]).length || r.moneyTruncated).map((r) => JSON.stringify(r))).toEqual([]);
});
