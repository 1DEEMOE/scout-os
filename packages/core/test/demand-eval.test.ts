import { describe, expect, it } from "vitest";
import { evaluate } from "../src/demand/eval/runner";
import { EVAL_RECORDS, EVAL_SUPPLIERS } from "../src/demand/eval/dataset";
import { EVAL_B_RECORDS } from "../src/demand/eval/dataset-b";
import { EVAL_C_RECORDS } from "../src/demand/eval/dataset-c";
import { classifyIntent } from "../src/demand/intent";
import { contentKey, fuzzyEq, osa, canonicalize, tsQueryTerms, STOP_WORDS } from "../src/demand/index-store";
import { equivalents } from "../src/demand/supply";
import baseline from "../src/demand/eval/baseline-v0.json";
import firstB from "../src/demand/eval/blind-b-first-run.json";
import firstC from "../src/demand/eval/blind-c-first-run.json";

/**
 * Evaluation datasets are SYNTHETIC and one-author (see src/demand/eval/dataset.ts). These tests guard against regression on
 * known numbers; they are NOT evidence of live-source quality. Set A was tuned on. B was blind once, then used. C was blind once.
 */
describe("evaluation datasets: structure", () => {
  it("every record is labeled, unique, and synthetic", () => {
    const all = [...EVAL_RECORDS, ...EVAL_B_RECORDS, ...EVAL_C_RECORDS];
    expect(new Set(all.map((r) => r.id)).size).toBe(all.length);
    for (const r of all) { expect(EVAL_SUPPLIERS.some((s) => s.id === r.supplierId)).toBe(true); expect(r.relevant ? r.grade > 0 : r.grade === 0).toBe(true); if (!r.relevant) expect(r.negative, r.id).toBeTruthy(); }
  });
  it("includes every owner example: windshield, janitorial, quarterly bookkeeping vs individual tax prep", () => {
    expect(EVAL_RECORDS.find((r) => r.title === "Replace cracked windshield on county pickup")?.relevant).toBe(true);
    expect(EVAL_RECORDS.find((r) => r.title === "Commercial janitorial contract for administration building")?.relevant).toBe(true);
    const q = EVAL_RECORDS.filter((r) => r.title === "Quarterly bookkeeping assistance");
    expect(q.find((r) => r.supplierId === "tax_individual")?.relevant).toBe(false);
    expect(q.find((r) => r.supplierId === "bookkeeping")?.relevant).toBe(true);
  });
  it("the recorded pre-change baseline is the failing one (recall under 10%)", () => { expect(baseline.micro.all.recall).toBeLessThan(0.1); });
});

describe("measured quality (regression floors; synthetic data)", () => {
  const m = (recs: typeof EVAL_RECORDS, v: "active" | "extended" = "active") => evaluate(recs, undefined, v);
  it("set A (tuned on): floors", () => { const r = m(EVAL_RECORDS); expect(r.micro.all.precision).toBeGreaterThanOrEqual(0.97); expect(r.micro.all.recall).toBeGreaterThanOrEqual(0.99); });
  it("set A held-out split was seen at diagnostic level, so it is not independent either", () => { const r = m(EVAL_RECORDS); expect(r.micro.heldout.recall).toBeGreaterThanOrEqual(0.95); });
  it("set B (first run was blind, since used)", () => { const r = m(EVAL_B_RECORDS); expect(r.micro.all.precision).toBeGreaterThanOrEqual(0.95); expect(r.micro.all.recall).toBeGreaterThanOrEqual(0.95); });
  it("set C (blind first run): no worse than recorded", () => { const r = m(EVAL_C_RECORDS); expect(r.micro.all.precision).toBeGreaterThanOrEqual(firstC.active.micro.precision - 1e-9); expect(r.micro.all.recall).toBeGreaterThanOrEqual(firstC.active.micro.recall - 1e-9); });
  it("blind first runs are recorded and are lower than the tuned scores (the gap is the overfit)", () => {
    expect(firstB.active.micro.precision).toBeLessThan(0.8); expect(firstC.active.micro.recall).toBeLessThan(0.95);
  });
  it("never leaks the unambiguous non-demand classes in any set", () => {
    for (const recs of [EVAL_RECORDS, EVAL_B_RECORDS]) { const r = m(recs); for (const k of ["seller_not_buyer", "expired", "unsupported_geography", "missing_qualification", "duplicate_syndicated", "unverified_consumer", "stale"]) expect(r.byNegative[k]?.leaked ?? 0, k).toBe(0); }
  });
  it("extended view finds emerging and strategic records without losing precision on set A", () => { const a = m(EVAL_RECORDS, "active"), e = m(EVAL_RECORDS, "extended"); expect(e.micro.all.tp).toBeGreaterThan(a.micro.all.tp); expect(e.micro.all.precision).toBeGreaterThanOrEqual(a.micro.all.precision - 0.02); });
});

describe("search-quality building blocks", () => {
  it("intent: seller and educational text are rejected only on positive evidence", () => {
    expect(classifyIntent("Roswell Auto Glass offers windshield replacement", "We offer same-day windshield replacement. Call today for a free quote!")).toBe("seller");
    expect(classifyIntent("How to tell if your windshield needs replacement", "A guide to cracks and chips.")).toBe("educational");
    expect(classifyIntent("Is your AC making noise? Here is why", "Reasons explained.")).toBe("educational");
    expect(classifyIntent("Install sod on a new retail pad", "Install sod on a new retail pad site.")).toBe("unknown");
    expect(classifyIntent("Leak repair on flat roof", "Our congregation needs a leak repaired on the flat roof of the church hall.")).toBe("request");
  });
  it("misspellings: long words tolerate typos, short words never do", () => {
    expect(fuzzyEq("windsheild", "windshield")).toBe(true); expect(osa("windsheild", "windshield")).toBe(1);
    expect(fuzzyEq("replacment", "replacement")).toBe(true);
    expect(fuzzyEq("roof", "proof")).toBe(false); expect(fuzzyEq("carpet", "carport")).toBe(false); expect(fuzzyEq("wash", "wish")).toBe(false);
    expect(canonicalize(["windsheild", "roof"], ["windshield", "roofing"])).toEqual(["windshield", "roof"]);
  });
  it("content key: needs a named organization and long enough text; identical boilerplate across organizations is not a copy", () => {
    const base = { evidenceExcerpt: "The city seeks vendors for vehicle glass replacement across its municipal fleet.", requestedService: "vehicle glass replacement" };
    expect(contentKey({ ...base, organizationName: "City of Example" })).toBe(contentKey({ ...base, organizationName: "city of example!" }));
    expect(contentKey({ ...base, organizationName: "City of Example" })).not.toBe(contentKey({ ...base, organizationName: "Other City" }));
    expect(contentKey({ ...base, organizationName: null })).toBeNull(); expect(contentKey({ evidenceExcerpt: "short", requestedService: "x", organizationName: "A" })).toBeNull();
  });
  it("custom industries get well-known equivalent names", () => { expect(equivalents("commercial pressure washing")).toContain("power washing"); expect(equivalents("underwater basket weaving")).toEqual(["underwater basket weaving"]); });
  it("tsquery terms: stop words and punctuation never reach PostgreSQL (parity-run finding)", () => {
    expect(STOP_WORDS.has("services")).toBe(true);
    expect(tsQueryTerms(["Janitorial", "services", "office-cleaning!", "the", "a"])).toBe("janitorial | officecleaning");
    expect(tsQueryTerms(["services", "the"])).toBe("");
  });
});
