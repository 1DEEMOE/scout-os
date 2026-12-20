import { describe, expect, it } from "vitest";
import {
  assertNoLeakage, assertNoRuleLeakage, blindPacket, independence, MIN_SAMPLE, scoreBenchmark, splitCandidates,
  type BenchmarkCandidate, type BlindLabel, type LabellerAttestation,
} from "../src/eval/opportunity-benchmark";

/** These tests check the benchmark machinery with toy inputs. They are not, and must never be reported as, benchmark results. */
const cand = (id: string, observedAt: string, dedupeKey = id): BenchmarkCandidate => ({
  id, dedupeKey, observedAt, name: `Business ${id}`, location: { county: "Cobb", state: "GA" }, evidence: ["Hail 1.75 in. reported 0.5 mi away (NOAA SPC)"], contactFields: { email: true, phone: false, address: true },
});
const lab = (candidateId: string, verdict: BlindLabel["verdict"], labeller = "rater-a", extra: Partial<BlindLabel> = {}): BlindLabel => ({ candidateId, labeller, labelledAt: "2027-01-10T00:00:00Z", verdict, inServiceArea: true, contactable: true, reasons: [], ...extra });
const clean = (labeller: string): LabellerAttestation => ({ labeller, isSystemAuthor: false, hasSeenScoringRules: false, hasSeenEngineOutputForTheseCandidates: false, attestedAt: "2027-01-01T00:00:00Z" });

describe("leakage guards", () => {
  it("temporal split; evaluation drops duplicates of development entities and collapses its own duplicates", () => {
    const s = splitCandidates([cand("a", "2026-11-01T00:00:00Z", "k1"), cand("b", "2026-12-20T00:00:00Z", "k1"), cand("c", "2026-12-21T00:00:00Z", "k2"), cand("d", "2026-12-22T00:00:00Z", "k2")], "2026-12-15T00:00:00Z");
    expect(s.dev.map((c) => c.id)).toEqual(["a"]);
    expect(s.removedForDuplicateLeakage).toEqual(["b"]);
    expect(s.eval.map((c) => c.id)).toEqual(["c"]);
    expect(s.duplicatesInEval).toBe(1);
    expect(() => assertNoLeakage(s, "2026-12-15T00:00:00Z")).not.toThrow();
  });

  it("refuses temporal and duplicate leakage when a split is assembled by hand", () => {
    expect(() => assertNoLeakage({ dev: [], eval: [cand("x", "2026-12-01T00:00:00Z")] }, "2026-12-15T00:00:00Z")).toThrow(/temporal leakage/);
    expect(() => assertNoLeakage({ dev: [cand("y", "2026-12-01T00:00:00Z", "same")], eval: [cand("z", "2026-12-20T00:00:00Z", "same")] }, "2026-12-15T00:00:00Z")).toThrow(/duplicate leakage/);
  });

  it("a blind packet carries observable facts only, in an order unrelated to engine rank; any score field is refused", () => {
    const evalSet = ["c1", "c2", "c3", "c4"].map((id) => cand(id, "2026-12-20T00:00:00Z"));
    const p = blindPacket(evalSet, "salt-1", "Fulton, Cobb, DeKalb (GA)");
    expect(Object.keys(p.candidates[0]!).sort()).toEqual(["contactFields", "evidence", "id", "location", "name", "observedAt"]);
    expect(p.candidates.map((c) => c.id)).not.toEqual(["c1", "c2", "c3", "c4"]);
    expect(blindPacket(evalSet, "salt-1", "x").candidates.map((c) => c.id)).toEqual(p.candidates.map((c) => c.id)); // deterministic
    expect(() => blindPacket([{ ...evalSet[0]!, score: 80 } as never], "s", "x")).toThrow(/leakage/);
    expect(() => assertNoRuleLeakage({ candidates: [{ id: "a", intelligence: { classification: "hot" } }] })).toThrow(/packet.candidates\[0\].intelligence/);
  });
});

describe("independence", () => {
  it("labels from the system's author, or from anyone who saw the rules or the engine output, are not independent", () => {
    expect(independence([clean("r1")], [lab("a", "positive", "r1")]).independent).toBe(true);
    expect(independence([{ ...clean("claude"), isSystemAuthor: true }], [lab("a", "positive", "claude")]).statement).toMatch(/Not independent/);
    expect(independence([], [lab("a", "positive", "r1")]).statement).toMatch(/No attestation/);
  });
});

describe("metrics", () => {
  const ranked = Array.from({ length: 12 }, (_, i) => ({ candidateId: `c${i}`, rank: i + 1, claimedInArea: i !== 3, hasEvidence: i !== 11, discoveredAt: `2026-12-20T00:${String(10 + i).padStart(2, "0")}:00Z` }));
  const labels = [
    ...ranked.slice(0, 10).map((r, i) => lab(r.candidateId, i < 6 ? "positive" : i < 9 ? "negative" : "ambiguous", "r1", { inServiceArea: i === 3 ? true : true, contactable: i % 2 === 0 })),
    lab("pool-1", "positive", "r1"), lab("pool-2", "negative", "r1"),
  ];

  it("reports precision@k, recall over a labelled pool, false positives, geography, contactability and evidence with Wilson intervals", () => {
    const r = scoreBenchmark({ ranked, labels, attestations: [clean("r1")], runStartedAt: "2026-12-20T00:00:00Z", duplicatesInEval: 1, evalSize: 14 });
    expect(r.precisionAt10).toMatchObject({ value: 0.6, n: 10 });
    expect(r.precisionAt10.lo!).toBeLessThan(0.6);
    expect(r.recall).toMatchObject({ measurable: true, n: 7 }); // 6 returned positives + 1 pool positive
    expect(r.recall.value).toBeCloseTo(6 / 7);
    expect(r.falsePositiveRate).toMatchObject({ value: 0.3, n: 10 });
    expect(r.geographicAccuracy).toMatchObject({ n: 10, value: 0.9 }); // rank 4 claimed out of area, labeller said in
    expect(r.contactability).toMatchObject({ n: 10, value: 0.5 });
    expect(r.evidenceCoverage.value).toBeCloseTo(11 / 12);
    expect(r.duplicateRate.value).toBeCloseTo(1 / 15);
    expect(r.timeToFirstQualifiedMinutes).toBe(10);
  });

  it("makes no claim below the minimum sample or without independent labellers, and says why", () => {
    const r = scoreBenchmark({ ranked, labels, attestations: [clean("r1")], runStartedAt: "2026-12-20T00:00:00Z" });
    expect(r.sample.sufficient).toBe(false);
    expect(r.claimable).toBe(false);
    expect(r.notes.join(" ")).toMatch(new RegExp(`at least ${MIN_SAMPLE}`));
    expect(scoreBenchmark({ ranked, labels, attestations: [{ ...clean("r1"), hasSeenScoringRules: true }], runStartedAt: "2026-12-20T00:00:00Z" }).independence.independent).toBe(false);
  });

  it("cost and booking metrics are null or zero-n when there is no data, and revenue keeps manual and confirmed apart", () => {
    const r = scoreBenchmark({ ranked, labels, attestations: [clean("r1")], runStartedAt: "2026-12-20T00:00:00Z", outcomes: [{ candidateId: "c0", booked: true, revenueCents: 45000, confirmed: false }] });
    expect(r.costPerQualifiedCents).toBeNull();
    expect(r.notes.join(" ")).toMatch(/Cost per qualified opportunity is not measurable/);
    expect(r.bookingConversion).toMatchObject({ n: 6 });
    expect(r.attributedRevenueCents).toEqual({ manualOrUnconfirmed: 45000, confirmed: 0 });
  });

  it("a tie between labellers becomes ambiguous, never positive", () => {
    const r = scoreBenchmark({ ranked: ranked.slice(0, 1), labels: [lab("c0", "positive", "r1"), lab("c0", "negative", "r2")], attestations: [clean("r1"), clean("r2")], runStartedAt: "2026-12-20T00:00:00Z" });
    expect(r.sample).toMatchObject({ positives: 0, ambiguous: 1 });
  });
});
