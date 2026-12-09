/**
 * Owner-run discovery workflow: extract (optional) -> validate -> verify schema -> scan -> review package, with provenance and cost measurements.
 * Reads a profile file and (unless --input is given) reads Overture Places for ONE bounding box via the DuckDB CLI. Writes only inside --out-dir.
 * Never connects to a Nodwright database, never sends anything, never stores credentials.
 *
 *   npx tsx packages/core/scripts/discovery-run.ts --profile p.json --release 2026-11-18.0 [--out-dir apex-runs] [--fetch-taxonomy] [--taxonomy-release 2026-10-21.0]
 *   npx tsx packages/core/scripts/discovery-run.ts --profile p.json --release 2026-11-18.0 --input places.ndjson      (skip extraction)
 *   add --inspect to STOP after listing which categories really exist in the territory (no target labels needed); add --search auto,taxi,... to filter that list
 * Exit: 0 succeeded, 2 partial, 1 failed / bad arguments / prerequisite missing.
 */
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { join, resolve } from "node:path";
import {
  buildExtractSql, buildReviewReport, inspectExtract, parseTaxonomyCsv, searchCategories, planDiscovery, reviewCsv, runScan, taxonomyCsvUrl, PROVIDER_LICENSES, RELEASE_ID,
  type DiscoveryProfile, type TaxonomyRegistry,
} from "../src/discovery";

const arg = (k: string): string | undefined => { const i = process.argv.indexOf(`--${k}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const flag = (k: string) => process.argv.includes(`--${k}`);
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const fileSha = async (p: string) => { const h = createHash("sha256"); for await (const c of createReadStream(p)) h.update(c as Buffer); return h.digest("hex"); };
const say = (s: string) => console.log(s);

async function main(): Promise<number> {
  const profilePath = arg("profile"), release = arg("release");
  if (!profilePath || !release) { console.error("usage: --profile <json> --release <id, e.g. 2026-11-18.0> [--input <ndjson>] [--out-dir <dir>] [--fetch-taxonomy] [--taxonomy-csv <file>]"); return 1; }
  if (!RELEASE_ID.test(release)) { console.error("release must look like 2026-11-18.0"); return 1; }
  let profile: DiscoveryProfile;
  try { profile = JSON.parse(readFileSync(profilePath, "utf8")) as DiscoveryProfile; } catch { console.error("could not read the profile file"); return 1; }
  const inspect = flag("inspect");
  // Inspect mode needs only the territory; the placeholder label is never used for matching.
  const planned = planDiscovery(inspect ? { ...profile, targetCategories: profile.targetCategories?.length ? profile.targetCategories : ["inspect_only_placeholder"] } : profile);
  if (!planned.ok) { console.error("profile rejected:\n - " + planned.errors.join("\n - ")); return 1; }
  const plan = planned.plan;

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const runDir = resolve(arg("out-dir") ?? "apex-runs", `${release}_${stamp}`);
  mkdirSync(runDir, { recursive: true });
  const prov: Record<string, unknown> = { tool: "nodwright discovery-run", startedAt: new Date().toISOString(), release, profileSha256: sha(readFileSync(profilePath)), plan, strategy: plan.strategy, licenseTable: PROVIDER_LICENSES, licenseTableSource: "Overture Places guide and attribution page, retrieved 2026-12-06" };

  // 1. Obtain the dataset (authorized environment only).
  let input = arg("input"); const t0 = Date.now();
  if (!input) {
    const out = join(runDir, "places.ndjson"); const sqlPath = join(runDir, "extract.sql");
    const sql = buildExtractSql(plan, release, out.replace(/\\/g, "/"), arg("source"));
    if (!sql.ok) { console.error(sql.error); return 1; }
    writeFileSync(sqlPath, sql.sql);
    const ver = spawnSync("duckdb", ["--version"], { encoding: "utf8" });
    if (ver.error || ver.status !== 0) { console.error("DuckDB CLI not found. Install it (Windows: `winget install DuckDB.cli`), reopen the terminal, and run again."); return 1; }
    prov.duckdbVersion = ver.stdout.trim(); prov.extractSqlSha256 = sha(sql.sql);
    say(`extracting bounding box from Overture ${release} (reads only that box; size depends on the metro) ...`);
    const r = spawnSync("duckdb", ["-c", `.read ${sqlPath.replace(/\\/g, "/")}`], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    if (r.status !== 0) { console.error("extraction failed:\n" + (r.stderr || r.stdout || String(r.error)).slice(0, 2000) + "\nIf the error names a missing column, the release schema differs from what this workflow expects."); return 1; }
    input = out;
  }
  prov.extractSeconds = Math.round((Date.now() - t0) / 100) / 10;

  // 2. Validate the file.
  if (!existsSync(input)) { console.error("input file does not exist"); return 1; }
  const size = statSync(input).size;
  if (size === 0) { console.error("the extract is empty (0 bytes): wrong release, wrong territory, or an interrupted download"); return 1; }
  prov.input = { path: input, bytes: size, sha256: await fileSha(input) };

  if (inspect) {
    const rowsI: unknown[] = []; let bad = 0;
    try { const rl = createInterface({ input: createReadStream(input, { encoding: "utf8" }), crlfDelay: Infinity }); for await (const line of rl) { if (!line.trim()) continue; try { rowsI.push(JSON.parse(line)); } catch { bad++; } } } catch { console.error("could not read the extract"); return 1; }
    const ins = inspectExtract(rowsI, plan);
    const kws = (arg("search") ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    const hits = kws.length ? searchCategories(ins, kws) : [];
    const md = [`# Categories present in the territory (${release})`, "", `rows ${ins.rowsRead} (unparseable lines ${bad}); usable ${ins.usable}; inside territory ${ins.inTerritory}; closed there ${ins.closedInTerritory}; unknown status there ${ins.unknownStatusInTerritory}.`, `category schema: ${JSON.stringify(ins.rowsByCategorySchema)}. datasets: ${JSON.stringify(ins.distinctDatasets)}. dropped for unknown licence: ${JSON.stringify(ins.unlicensedDatasets)}.`, "",
      ...(kws.length ? [`## Matches for: ${kws.join(", ")}`, "", ...(hits.length ? hits.map((c) => `- ${c.label} (${c.count})  path: ${c.path.join(" > ")}`) : ["(none: those words match no category present in this territory)"]), ""] : []),
      "## All categories (count)", "", ...ins.categories.map((c) => `- ${c.label} (${c.count})  path: ${c.path.join(" > ")}`), ""].join("\n");
    writeFileSync(join(runDir, "categories.md"), md); writeFileSync(join(runDir, "provenance.json"), JSON.stringify({ ...prov, mode: "inspect", input: prov.input }, null, 2));
    say(`inspected ${ins.rowsRead} rows; ${ins.categories.length} categories present in the territory\ncategory list: ${join(runDir, "categories.md")}\nNext: put EXACT labels from that list into targetCategories in your profile and run again without --inspect.`);
    return ins.usable > 0 ? 0 : 1;
  }

  // 3. Optional official taxonomy (owner's authorized environment).
  let official: TaxonomyRegistry | undefined; const taxRel = arg("taxonomy-release") ?? "2026-10-21.0";
  try {
    let text: string | null = null; let from = "";
    if (arg("taxonomy-csv")) { text = readFileSync(arg("taxonomy-csv")!, "utf8"); from = arg("taxonomy-csv")!; }
    else if (flag("fetch-taxonomy")) { const url = taxonomyCsvUrl(taxRel); const resp = await fetch(url, { signal: AbortSignal.timeout(30_000) }); if (!resp.ok) throw new Error(`HTTP ${resp.status}`); text = await resp.text(); from = url; writeFileSync(join(runDir, "taxonomy.csv"), text); }
    if (text !== null) { const t = parseTaxonomyCsv(text, taxRel); if (t.ok) { official = t.registry; prov.taxonomy = { from, release: taxRel, sha256: sha(text), labels: t.registry.labels.size }; } else { prov.taxonomy = { from, error: t.error }; say(`warning: taxonomy file not usable (${t.error}); continuing with labels observed in the data`); } }
  } catch (e) { prov.taxonomy = { error: String(e) }; say(`warning: could not obtain taxonomy (${String(e)}); continuing with labels observed in the data`); }

  // 4. Read, verify schema, scan.
  const rows: unknown[] = []; let readerErrors = 0;
  try { const rl = createInterface({ input: createReadStream(input, { encoding: "utf8" }), crlfDelay: Infinity }); for await (const line of rl) { if (!line.trim()) continue; try { rows.push(JSON.parse(line)); } catch { readerErrors++; } } }
  catch { console.error("could not read the extract"); return 1; }
  const s0 = Date.now();
  const result = runScan(rows, plan, { release, now: () => new Date(), readerErrors, officialTaxonomy: official, allowLegacySchema: flag("allow-legacy") });
  prov.scanSeconds = Math.round((Date.now() - s0) / 100) / 10; prov.finishedAt = new Date().toISOString();

  // 5. Review package.
  const report = buildReviewReport(result, plan, { title: `Discovery review: ${profile.businessName}`, topN: Number(arg("top") ?? 25) });
  writeFileSync(join(runDir, "report.md"), report.markdown); writeFileSync(join(runDir, "top25.csv"), reviewCsv(report.rows));
  writeFileSync(join(runDir, "scan-result.json"), JSON.stringify(result, null, 2)); writeFileSync(join(runDir, "provenance.json"), JSON.stringify({ ...prov, status: result.status, counters: result.counters, measured: report.measured }, null, 2));
  say(`scan ${result.status.toUpperCase()}: ${result.candidates.length} candidates from ${result.counters.rowsRead} rows (${prov.scanSeconds}s scan, extract ${(size / 1048576).toFixed(1)} MB)`);
  for (const p of result.problems) say(`  PROBLEM: ${p}`); for (const w of result.warnings) say(`  warning: ${w}`);
  say(`review package: ${runDir}\n  report.md  top25.csv  scan-result.json  provenance.json`);
  return result.status === "succeeded" ? 0 : result.status === "partial" ? 2 : 1;
}
main().then((c) => process.exit(c), (e) => { console.error("unexpected error:", e instanceof Error ? e.message : e); process.exit(1); });
