import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { evidenceDir } from "./evidence-dir";

const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { emptyOrgId: string; password: string };
const shots = evidenceDir("radar");
const dir = mkdtempSync(path.join(os.tmpdir(), "apex-import-"));
const cwd = path.resolve(import.meta.dirname, "..");
async function signIn(page: Page, email: string) {
  for (let attempt = 0; ; attempt++) {
    await page.goto("/sign-in"); await page.getByLabel("Email").fill(email); await page.getByLabel("Password").fill(seed.password); await page.getByRole("button", { name: "Sign in" }).click();
    try { await expect(page).toHaveURL(/\/orgs$/, { timeout: 5000 }); return; } catch (err) { if (attempt >= 4) throw err; await page.waitForTimeout(11_000); }
  }
}
test.beforeAll(() => { execSync("npx tsx e2e/radar-seed.ts", { cwd, env: process.env, stdio: "pipe" }); execSync(`npx tsx e2e/import-fixture.ts ${dir}`, { cwd, env: process.env, stdio: "pipe" }); });
test.afterAll(() => { // leave the shared "empty" workspace empty for the other specs
  execSync(`PGPASSWORD=owner_dev_pw psql -h localhost -U wos_owner -d wos_e2e -q -c "SELECT set_config('app.tenant_id', '${seed.emptyOrgId}', false); DELETE FROM discovery_scans; DELETE FROM intelligence_sources WHERE kind = 'overture_places';"`, { stdio: "pipe" });
});

test.describe("Owner-run import in the app (SYNTHETIC files; proves the upload path, not real data)", () => {
  test("a corrupt file imports nothing and says so; a valid synthetic file imports and is labelled; accessible", async ({ page }) => {
    test.setTimeout(180_000);
    await signIn(page, "owner@e2e.test");
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.goto(`/orgs/${seed.emptyOrgId}/scout/radar`);
    await expect(page.getByRole("heading", { name: "No scan has been run yet" })).toBeVisible();
    await page.getByText("Load results from a file (for testing discovery)").click();
    await page.getByLabel("Business name").fill("Ascend Auto Glass (synthetic)");
    await page.getByLabel("Approved plan file (JSON)").setInputFiles(path.join(dir, "strategy.json"));
    await page.getByLabel("Scan result file (JSON)").setInputFiles(path.join(dir, "scan.json"));
    await page.getByLabel("Source details file (JSON)").setInputFiles(path.join(dir, "bad-prov.json"));
    await page.getByRole("button", { name: "Check and import" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Nothing was imported." })).toBeVisible();
    await expect(page.getByRole("heading", { name: "No scan has been run yet" })).toBeVisible();   // nothing persisted
    await page.getByLabel("Source details file (JSON)").setInputFiles(path.join(dir, "prov.json"));
    await page.getByRole("button", { name: "Check and import" }).click();
    await expect(page.getByText(/Imported test data \(marked synthetic\)\. 2 of 2 businesses accepted, 0 not accepted\./)).toBeVisible();
    await expect(page.getByText("Import i0001 (synthetic)")).toBeVisible();
    await expect(page.getByText("Import i0003 (synthetic)")).toHaveCount(0);           // bakery was filtered by the scan and never reaches the file
    const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect(r.violations.map((v) => `${v.id}: ${v.nodes.slice(0, 2).map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);
    await page.screenshot({ path: path.join(shots, "import-after-desktop.png"), fullPage: true });
  });
});
