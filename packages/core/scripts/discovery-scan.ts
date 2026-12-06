/**
 * Owner-run discovery scan over a LOCAL Overture Places extract (newline-delimited JSON). No network, no database, no sending.
 *   npx tsx packages/core/scripts/discovery-scan.ts --profile profile.json --input places.ndjson --release 2026-11-18.0 [--out report.json]
 * Exit code: 0 succeeded, 2 partial, 1 failed or bad arguments. A failed scan never prints a results table as if it had worked.
 */
import { createReadStream, writeFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { planDiscovery, runScan, type DiscoveryProfile } from "../src/discovery";

const arg = (k: string): string | undefined => { const i = process.argv.indexOf(`--${k}`); return i >= 0 ? process.argv[i + 1] : undefined; };
async function main(): Promise<number> {
  const profilePath = arg("profile"), input = arg("input"), release = arg("release"), out = arg("out");
  if (!profilePath || !input || !release) { console.error("usage: --profile <json> --input <ndjson> --release <id> [--out <json>]"); return 1; }
  let profile: DiscoveryProfile;
  try { profile = JSON.parse(readFileSync(profilePath, "utf8")) as DiscoveryProfile; } catch { console.error("could not read the profile file"); return 1; }
  const planned = planDiscovery(profile);
  if (!planned.ok) { console.error("profile rejected:\n - " + planned.errors.join("\n - ")); return 1; }

  const rows: unknown[] = []; let readerErrors = 0;
  try {
    const rl = createInterface({ input: createReadStream(input, { encoding: "utf8" }), crlfDelay: Infinity });
    for await (const line of rl) { if (!line.trim()) continue; try { rows.push(JSON.parse(line)); } catch { readerErrors++; } }
  } catch { console.error("could not read the input file"); return 1; }

  const r = runScan(rows, planned.plan, { release, now: () => new Date(), readerErrors });
  console.log(`scan ${r.status.toUpperCase()}  release ${r.release}`);
  for (const p of r.problems) console.log(`  problem: ${p}`);
  console.log("  counters:", JSON.stringify(r.counters));
  if (r.status !== "failed") {
    if (r.noOpportunitiesFound) console.log("  no businesses matched this profile in this extract (this is a result, not an error)");
    for (const c of r.candidates.slice(0, 25)) console.log(`  ${c.distanceMiles.toFixed(1).padStart(5)} mi  ${c.name}  [${c.evidence[0]!.matchedLabel}]  ${c.phone?.value ?? "no phone"}`);
  }
  if (out) writeFileSync(out, JSON.stringify(r, null, 2));
  return r.status === "succeeded" ? 0 : r.status === "partial" ? 2 : 1;
}
main().then((c) => process.exit(c));
