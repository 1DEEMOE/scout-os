import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { evidenceDir } from "./evidence-dir";

/**
 * Convergence B end-to-end proof, through the real web app, AI providers disabled, synthetic data only:
 *   register -> create workspace -> (Pro plan via the operator mechanism) -> describe the business -> confirm territory and customers -> review strategy ->
 *   open Find customers -> confirm services -> search -> review the clearly labelled SYNTHETIC opportunities -> inspect evidence -> save a prospect ->
 *   open the CRM record -> record a next step.
 * The same journey runs for auto glass, commercial cleaning, tax preparation and a custom industry. Nothing here is live discovery, nothing is sent.
 * Timings and interaction counts are measured, and are about CONFIGURATION, not about discovering customers.
 */
const root = path.resolve(import.meta.dirname, "..");
const out = evidenceDir("convergence-b");
mkdirSync(out, { recursive: true });
const PW = "synthetic passphrase 42";
const stamp = Date.now();
test.describe.configure({ mode: "serial" });

async function axe(page: Page, where: string) {
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(r.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`), `axe on ${where}`).toEqual([]);
}

interface Case { key: string; business: string; description: string; services: string; confirmServices: string[]; customers: string; expectClass: RegExp; objective: string }
const CASES: Case[] = [
  { key: "auto-glass", business: "Ascend Auto Glass", description: "I run a mobile windshield repair and replacement service. I want more commercial customers.", services: "windshield replacement, chip repair", confirmServices: ["windshield replacement", "chip repair"], customers: "dealerships and fleet managers", expectClass: /Direct request|Open bid/, objective: "Build commercial relationships" },
  { key: "commercial-cleaning", business: "Piedmont Commercial Cleaning", description: "We are a commercial cleaning company serving offices and medical buildings with janitorial services.", services: "janitorial services, floor care", confirmServices: ["janitorial services", "floor care"], customers: "office managers and property managers", expectClass: /Direct request|Open bid/, objective: "Win recurring contracts" },
  { key: "tax-preparation", business: "Magnolia Tax Studio", description: "We are a tax preparation and bookkeeping firm for small businesses and self-employed people.", services: "tax preparation, bookkeeping", confirmServices: ["tax preparation", "bookkeeping"], customers: "small business owners", expectClass: /Direct request|Open bid/, objective: "Find new customers" },
  { key: "custom-murals", business: "Brick and Brush Murals", description: "We own a mural painting business that paints large murals on storefronts and warehouse walls.", services: "storefront murals", confirmServices: ["storefront murals"], customers: "restaurants and retail shops", expectClass: /Direct request|Open bid/, objective: "Find new customers" },
];

for (const c of CASES) {
  test(`journey: ${c.key} (synthetic, AI off)`, async ({ page }) => {
    test.setTimeout(300_000);
    const errors: string[] = []; page.on("pageerror", (e) => errors.push(e.message));
    await page.setViewportSize({ width: 390, height: 844 });
    let interactions = 0; const marks: Record<string, number> = {}; const t0 = Date.now(); const mark = (k: string) => { marks[k] = Date.now() - t0; };
    const click = async (l: ReturnType<Page["locator"]>) => { interactions++; await l.click(); };
    const fill = async (l: ReturnType<Page["locator"]>, v: string) => { interactions++; await l.fill(v); };
    const email = `journey-${c.key}-${stamp}@e2e.test`;
    const workspace = `${c.business} ${stamp}`;

    // 1. register
    await page.goto("/sign-up");
    await fill(page.getByLabel("Name"), "Synthetic Owner"); await fill(page.getByLabel("Email"), email); await fill(page.getByLabel("Password"), PW);
    await click(page.getByRole("button", { name: "Create account" }));
    await expect(page).toHaveURL(/\/orgs$/, { timeout: 30_000 }); mark("registered");

    // 2. create the workspace (first-run, one screen)
    await fill(page.getByLabel("Business name"), workspace);
    await click(page.getByRole("button", { name: "Create my workspace" }));
    await expect(page).toHaveURL(/\/orgs\/[0-9a-f-]+(\?|\/)/, { timeout: 60_000 }); mark("workspace");
    const orgId = page.url().match(/\/orgs\/([0-9a-f-]{36})/)![1]!;

    // 3. test mechanism: Pro plan for this disposable workspace; then the first landing goes straight into setup (flagship activation), not an empty dashboard
    execSync(`npx tsx e2e/journey-b-fixture.ts --plan-org ${orgId}`, { cwd: root, env: process.env, stdio: "pipe" });
    await page.goto(`/orgs/${orgId}?welcome=1`);
    await click(page.getByRole("link", { name: /Find customers looking for your services/ }));
    await expect(page).toHaveURL(new RegExp(`/orgs/${orgId}/scout/start`), { timeout: 30_000 });
    await expect(page.getByRole("heading", { level: 1, name: "Set up your acquisition plan" })).toBeVisible();
    await page.screenshot({ path: path.join(out, `${c.key}-1-setup.png`) });

    // 4. describe the business in ordinary words
    await fill(page.getByLabel("Business name"), c.business);
    await fill(page.getByLabel(/Services you offer/), c.services);
    await fill(page.getByLabel("What does your business do?"), c.description);
    await click(page.getByRole("button", { name: /^Continue$/ }));
    // 5. territory: a real, placed city and a distance
    await expect(page.getByRole("heading", { name: "Where do you work?" })).toBeVisible();
    await page.getByLabel("Near a place I work from").check();
    await fill(page.getByLabel("City", { exact: true }), "Atlanta, GA");
    await click(page.getByLabel("25 miles"));
    await click(page.getByRole("button", { name: /^Continue$/ }));
    // 6. ideal customers and goal
    await expect(page.getByRole("heading", { name: "Who do you want, and what do you want?" })).toBeVisible();
    await fill(page.getByLabel(/Who would you most like as customers/), c.customers);
    await click(page.getByLabel(c.objective));
    await click(page.getByRole("button", { name: /^(Continue|Review my plan)$/ }));
    // 7. strategy review, in plain language, then confirm
    await expect(page.getByRole("heading", { name: "Your plan, for you to check" })).toBeVisible();
    await expect(page.getByTestId("contact-note")).toContainText("does not allow anyone to be contacted");
    await expect(page.getByText("25 miles around Atlanta, GA")).toBeVisible();
    await expect(page.getByTestId("blockers")).toHaveCount(0);
    await page.screenshot({ path: path.join(out, `${c.key}-2-strategy.png`), fullPage: true });
    await click(page.getByRole("button", { name: "Confirm this plan" }));
    await expect(page.getByTestId("finished")).toBeVisible(); mark("plan_confirmed");

    // 8. open Find customers
    await click(page.getByTestId("go-find"));
    await expect(page.getByRole("heading", { level: 1, name: "Find customers looking for my services" })).toBeVisible();
    await expect(page.getByTestId("find-page")).toBeVisible();
    await expect(page.getByTestId("territory")).toContainText("25 miles around Atlanta, GA");
    // search is disabled until services are confirmed
    await expect(page.getByTestId("search-demo")).toBeDisabled();
    await expect(page.getByTestId("profile-summary")).toContainText("Not ready to search yet");
    // 9. confirm services
    await fill(page.getByTestId("services-input"), c.confirmServices.join(", "));
    await click(page.getByTestId("confirm-services"));
    await expect(page.getByTestId("profile-summary")).toContainText("Looking for", { timeout: 15_000 });
    await expect(page.getByTestId("profile-summary")).toContainText(c.confirmServices[0]!);
    await expect(page.getByTestId("search-demo")).toBeEnabled(); mark("services_confirmed");
    await axe(page, `${c.key} find page before search`);

    // 10. live search with no connected source: honest, nothing invented
    await click(page.getByTestId("search-live"));
    await expect(page.getByTestId("empty-detail")).toContainText("nothing was invented");
    await expect(page.getByTestId("demo-banner")).toHaveCount(0);
    await expect(page.getByTestId("opportunity")).toHaveCount(0); mark("first_search");

    // 11. the synthetic walkthrough: clearly labelled, five kinds kept apart
    await click(page.getByTestId("search-demo"));
    await expect(page.getByTestId("demo-banner")).toContainText("Synthetic demonstration"); mark("first_results");
    const cards = page.getByTestId("opportunity");
    expect(await cards.count()).toBeGreaterThan(1);
    await expect(page.getByTestId("counts")).toContainText("not added together");
    await expect(cards.first()).toContainText("Synthetic");
    await expect(page.locator("main")).not.toContainText(/distant|\(closed\)|unverified|furniture/i);   // traps excluded
    await page.screenshot({ path: path.join(out, `${c.key}-3-results.png`), fullPage: true });
    await axe(page, `${c.key} results`);

    // 12. inspect evidence
    const card = cards.first();
    await click(card.getByRole("button", { name: "See evidence and details" }));
    await expect(card.getByTestId("opportunity-details")).toContainText("Evidence");
    await expect(card.getByTestId("opportunity-details")).toContainText("Restrictions");
    await expect(card.getByTestId("opportunity-details")).toContainText("Not known");
    // 13. save the prospect, open the CRM record
    await click(card.getByTestId("save-prospect"));
    await expect(card.getByTestId("saved-box")).toContainText("Not a confirmed buyer"); mark("saved");
    await click(card.getByTestId("open-crm"));
    await expect(page).toHaveURL(new RegExp(`/orgs/${orgId}/sales/contacts/`), { timeout: 30_000 });
    await expect(page.locator("main")).toContainText("synthetic demonstration");
    await expect(page.locator("main")).toContainText(/Saved from Find customers/);
    await page.screenshot({ path: path.join(out, `${c.key}-4-crm.png`), fullPage: true });
    // 14. next step recorded on the saved result
    await page.goBack();
    await click(page.getByTestId("search-demo"));
    const again = page.getByTestId("opportunity").first();
    await expect(again.getByTestId("saved-box")).toBeVisible();
    await fill(again.getByTestId("next-input"), "Call to confirm the details and quote");
    await click(again.getByTestId("save-next"));
    await expect(again.getByTestId("next-saved")).toContainText("Call to confirm"); mark("next_action");

    // 15. responsive acceptance (auto glass only): real pages at six widths, no horizontal overflow, real screenshots
    if (c.key === "auto-glass") {
      const crmUrl = await (async () => { await again.getByTestId("open-crm").click(); await page.waitForURL(/\/sales\/contacts\//); return page.url(); })();
      const pages: [string, string][] = [["setup", `/orgs/${orgId}/scout/start`], ["find", `/orgs/${orgId}/scout/find`], ["crm", crmUrl]];
      const widths: [string, number, number][] = [["320", 320, 640], ["375", 375, 812], ["390", 390, 844], ["430", 430, 932], ["768", 768, 1024], ["desktop", 1280, 800]];
      const overflow: string[] = []; const preExisting: string[] = [];
      for (const [wname, w, h] of widths) {
        await page.setViewportSize({ width: w, height: h });
        for (const [pname, url] of pages) {
          await page.goto(url);
          await expect(page.locator("main")).toBeVisible();
          if (pname === "find") { await page.getByTestId("search-demo").click(); await expect(page.getByTestId("opportunity").first()).toBeVisible(); }
          const sw = await page.evaluate(() => ({ s: document.documentElement.scrollWidth, c: document.documentElement.clientWidth }));
          if (sw.s > sw.c) overflow.push(`${pname}@${wname}: scrollWidth ${sw.s} > ${sw.c}`);
          const small = await page.evaluate(() => [...document.querySelectorAll("button, a[href], input, select, textarea")].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && (r.height < 24 || r.width < 24); }).map((e) => `${e.closest("label,nav,header,section")?.tagName ?? ""}/${(e.closest("label,section,nav,header")?.textContent ?? "").trim().slice(0, 30)}/${e.tagName.toLowerCase()}[${(e.getAttribute("type") ?? "")}]${e.getAttribute("data-testid") ?? ""}:${(e.textContent ?? "").trim().slice(0, 20)}`));
          if (small.length) (pname === "crm" ? preExisting : overflow).push(`${pname}@${wname}: small targets ${small.join(" | ")}`);
          await page.screenshot({ path: path.join(out, `responsive-${pname}-${wname}.png`), fullPage: false });
          if (wname === "320") await axe(page, `${pname} at 320`);
        }
      }
      writeFileSync(path.join(out, "responsive-findings.json"), JSON.stringify({ widths: widths.map((x) => x[0]), pages: pages.map((x) => x[0]), problems: overflow, preExistingCrmNavigation: preExisting }, null, 1));
      expect(overflow).toEqual([]);
    }

    // measured, honestly: this is configuration time, not customer discovery
    const result = { industry: c.key, viewport: "390x844", interactions, millisecondsFromStart: marks, note: "Measures account + business configuration + search over SYNTHETIC records. It says nothing about how long finding real customers takes.", pageErrors: errors };
    writeFileSync(path.join(out, `${c.key}-timing.json`), JSON.stringify(result, null, 1));
    expect(errors).toEqual([]);
  });
}
