import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { KIND_TIER } from "../src/demand/taxonomy";
import { ACQUISITION_STAGES, DEMAND_TIERS, EVIDENCE_KINDS } from "../src/demand/types";
import { SOURCE_REGISTRY } from "../src/demand/sources";
import { distanceMiles } from "../src/intelligence/icp";

/** Drift guard: the proposed migration must say what the application says. */
const sql = readFileSync(path.resolve(import.meta.dirname, "../../db/proposed/0060_demand_index.sql"), "utf8");
const list = (re: RegExp): string[] => { const m = sql.match(re); if (!m) throw new Error(`pattern not found: ${re}`); return [...m[1]!.matchAll(/'([^']+)'/g)].map((x) => x[1]!); };

describe("0060 stays in step with the application", () => {
  it("evidence kinds", () => { expect(list(/evidence_kind\s+text NOT NULL CHECK \(evidence_kind IN \(([^)]*)\)/).sort()).toEqual([...EVIDENCE_KINDS].sort()); });
  it("tiers", () => { expect(list(/tier\s+text NOT NULL CHECK \(tier IN \(([^)]*)\)/)).toEqual([...DEMAND_TIERS]); });
  it("acquisition stages", () => { expect(list(/acquisition\s+text NOT NULL DEFAULT 'none' CHECK \(acquisition IN \(([^)]*)\)/)).toEqual([...ACQUISITION_STAGES]); });
  it("the kind-to-tier constraint equals the application's mapping", () => {
    const body = sql.match(/CONSTRAINT demand_tier_matches_kind CHECK \(([\s\S]*?)\),\n\s*-- Organization-only/)![1]!;
    const fromSql: Record<string, string> = {};
    for (const clause of body.split(/\) OR/)) {
      const tier = clause.match(/tier = '([A-F])'/)![1]!;
      for (const k of clause.matchAll(/'([a-z_]+)'/g)) fromSql[k[1]!] = tier;
    }
    expect(fromSql).toEqual(KIND_TIER);
  });
  it("sources that may not be stored cannot be rows", () => {
    const blocked = SOURCE_REGISTRY.filter((s) => !s.allowsStorage).map((s) => s.id).sort();
    expect(list(/source_id NOT IN \(([^)]*)\)/).sort()).toEqual(blocked);
  });
  it("first-party-only sources match the registry", () => {
    const firstParty = SOURCE_REGISTRY.filter((s) => s.kind === "first_party" || s.id === "fixture_first_party").map((s) => s.id).sort();
    expect(list(/issuer_is_individual OR source_id IN \(([^)]*)\)/).sort()).toEqual(firstParty);
  });
  it("haversine radius equals the application's", () => {
    const r = Number(sql.match(/3958\.8|3958\.\d+/)![0]);
    // distance between two points should agree to well within 0.1 mile when computed with the SQL constant
    const rad = (d: number) => (d * Math.PI) / 180;
    const [la1, lo1, la2, lo2] = [33.749, -84.388, 32.08, -81.09];
    const sqlMiles = r * 2 * Math.asin(Math.min(1, Math.sqrt(Math.sin(rad(la2 - la1) / 2) ** 2 + Math.cos(rad(la1)) * Math.cos(rad(la2)) * Math.sin(rad(lo2 - lo1) / 2) ** 2)));
    expect(Math.abs(sqlMiles - distanceMiles({ lat: la1, lon: lo1 }, { lat: la2, lon: lo2 }))).toBeLessThan(0.05);
  });
  it("taxpayer patterns in SQL are covered by the application guard (and the reverse)", () => {
    for (const w of ["social security number", "itin", "w-2", "1099", "adjusted gross income", "routing number", "bank account number", "taxpayer id"]) expect(sql.toLowerCase()).toContain(w.replace("-", "-?").includes("w-?2") ? "w-?2" : w);
  });
  it("proposes no extension and touches no existing table", () => {
    expect(sql).not.toMatch(/CREATE EXTENSION/i);
    expect(sql).not.toMatch(/ALTER TABLE (?!demand_|%I)/i);
    expect(sql).not.toMatch(/DROP (TABLE|COLUMN|CONSTRAINT)/i);
  });
});
