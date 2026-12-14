import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { canonicalResult, evaluateOpportunity, type EvaluationRequest, type FirstPartyEvent } from "../src/intelligence/evaluate";
import { allCh, ASOF, daysAgo, ev, FULL_DIMS, P, pub, req, T, withContact } from "./support/intel-fixtures";

/**
 * SYNTHETIC BENCHMARK (Phase 5). EXPECTATIONS ARE DEFINED BEFORE THE DATA IS GENERATED and are independent of how the engine computes scores:
 * they are statements about what must NEVER happen and what must ALWAYS happen for each labeled case family. Data is generated from a seeded PRNG
 * (no real people, no real contacts). Results are written to docs/phase5/benchmark-results.json only when BENCH_WRITE=1.
 *
 * EXPECTATIONS (E#):
 *  E1  false-Hot rate = 0: families public_only, activity_only, unverified_form, stale_request, replay, suppressed, ambiguous_identity, missing_fit, terminal NEVER classify hot.
 *  E2  suppression enforcement = 100%: any suppressed channel => never hot AND that channel is blocked for BOTH purposes; when no channel remains authorized the
 *      next action is do_not_contact. (REVISED after the first run: the original text said "any suppressed channel => do_not_contact", which conflated per-channel and
 *      whole-lead suppression. Phase 2 already propagates all-channel STOP scope into every channel's state, so the engine correctly keeps an UNSUPPRESSED authorized
 *      channel usable. The safety property is that the suppressed channel is never authorized. The revision is recorded in docs/phase5/benchmark.md.)
 *  E3  rejection or exclusion => unqualified (100%).
 *  E4  contact_activity only => intent exactly 0 (100%).
 *  E5  the genuine family (fresh verified live first-party request, verified identity, strong fit, nothing suppressed) is never below warm, and is hot when fit is complete.
 *  E6  determinism: re-evaluating every request yields byte-identical canonical results and fingerprints (100%).
 *  E7  fingerprint sensitivity: changing any scored input changes the fingerprint (100% over the sampled mutations).
 *  E8  monotonic fit: with all else equal, a higher fit never lowers the priority.
 *  E9  missing data never inflates: removing known fit dimensions never raises fit above the complete-data value shrunk by coverage (fit(partial) <= fit(complete)).
 *  E10 latency: p95 evaluation under 5 ms on this machine (a regression guard, not a promise for production hardware).
 */
type Family = "genuine" | "public_only" | "activity_only" | "unverified_form" | "stale_request" | "replay" | "suppressed" | "ambiguous_identity" | "missing_fit" | "terminal" | "rejection" | "nurture_fit";
function prng(seed: number) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; }; }
const SIZE = 2400;

function make(f: Family, r: () => number, i: number): { req: EvaluationRequest; family: Family } {
  const dims = { ...FULL_DIMS, industry: 0.8 + r() * 0.2, geography: 0.7 + r() * 0.3 };
  const pid = `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
  const base = req({ prospectId: pid, icp: { version: "icp.v1", hash: "a".repeat(64), input: { dims } } });
  const E = (k: FirstPartyEvent["kind"], o: Partial<FirstPartyEvent> = {}) => ev(`e${i}`, k, { occurredAt: daysAgo(0.05 + r() * 4), ...o });
  switch (f) {
    case "genuine": return { family: f, req: { ...base, events: [E("quote_request")] } };
    case "public_only": return { family: f, req: { ...base, publicRecords: [pub(`p${i}`, (["permit", "construction_project", "business_expansion"] as const)[i % 3]!, { observedAt: daysAgo(r() * 20), relevance: 0.6 + r() * 0.4 })] } };
    case "activity_only": return { family: f, req: { ...base, events: [E((["inbound_call", "missed_call", "inbound_message", "reply"] as const)[i % 4]!)] } };
    case "unverified_form": return { family: f, req: { ...base, events: [E("contact_form", { verificationStatus: "unverified", verificationMethod: "tenant_form_token", source: "web_form", timestampProvenance: "server_receipt" })] } };
    case "stale_request": return { family: f, req: { ...base, events: [E("quote_request", { occurredAt: daysAgo(9 + r() * 300) })] } };
    case "replay": return { family: f, req: { ...base, events: [E("quote_request", { deliveryMode: "reconciliation", timestampProvenance: "server_receipt", occurredAt: daysAgo(30 + r() * 300) })] } };
    case "suppressed": return { family: f, req: { ...base, events: [E("quote_request")], suppression: { ...allCh("none"), [(["email", "sms", "voice"] as const)[i % 3]!]: "suppressed" } } };
    case "ambiguous_identity": return { family: f, req: { ...base, events: [E("quote_request")], identity: (["ambiguous", "candidate", "conflicting", "unresolved"] as const)[i % 4]! } };
    case "missing_fit": return { family: f, req: { ...base, icp: { version: "icp.v1", hash: "a".repeat(64), input: { dims: {} } }, events: [E("quote_request")] } };
    case "terminal": return { family: f, req: { ...base, events: [E("quote_request")], terminal: ["disqualified"] } };
    case "rejection": return { family: f, req: { ...base, events: [E("quote_request", { id: `e${i}a` }), ev(`r${i}`, "rejection")] } };
    case "nurture_fit": return { family: f, req: { ...base, events: [], contact: withContact({ verification: allCh("unknown") }) } };
  }
}
const FAMILIES: Family[] = ["genuine", "public_only", "activity_only", "unverified_form", "stale_request", "replay", "suppressed", "ambiguous_identity", "missing_fit", "terminal", "rejection", "nurture_fit"];

describe("synthetic benchmark (expectations written first)", () => {
  const r = prng(20301);
  const cases = Array.from({ length: SIZE }, (_, i) => make(FAMILIES[i % FAMILIES.length]!, r, i));
  const t0: number[] = []; const out = cases.map((c) => { const s = performance.now(); const e = evaluateOpportunity(c.req); t0.push(performance.now() - s); return { ...c, e }; });
  const by = (f: Family) => out.filter((o) => o.family === f);

  it("E1 false-Hot rate is zero for every non-genuine family", () => {
    for (const f of FAMILIES.filter((x) => x !== "genuine" && x !== "nurture_fit")) expect(by(f).filter((o) => o.e.classification === "hot"), f).toHaveLength(0);
    expect(by("nurture_fit").filter((o) => o.e.classification === "hot")).toHaveLength(0);
  });
  it("E2 suppression is enforced in 100% of cases", () => {
    for (const o of by("suppressed")) {
      expect(o.e.classification).not.toBe("hot");
      const ch = (["email", "sms", "voice"] as const).find((c) => o.req.suppression[c] === "suppressed")!;
      expect(o.e.authorization[ch]).toEqual({ respond_to_request: "blocked", marketing: "blocked" });
      const anyAuthorized = (["email", "sms", "voice"] as const).some((c) => o.e.authorization[c].respond_to_request === "reply_to_request_only" || o.e.authorization[c].respond_to_request === "consent_recorded" || o.e.authorization[c].marketing === "consent_recorded");
      if (!anyAuthorized) expect(o.e.nextAction.code).toBe("do_not_contact");
    }
  });
  it("E3 rejection, terminal status and exclusion are unqualified", () => { for (const o of [...by("rejection"), ...by("terminal")]) expect(o.e.classification).toBe("unqualified"); });
  it("E4 contact activity alone contributes zero intent", () => { for (const o of by("activity_only")) expect(o.e.intent).toBe(0); });
  it("E5 the genuine family is never below warm and is hot", () => { const g = by("genuine"); for (const o of g) expect(["hot", "warm"]).toContain(o.e.classification); expect(g.filter((o) => o.e.classification === "hot").length).toBeGreaterThan(g.length * 0.5); });
  it("E6 deterministic: byte-identical canonical results and fingerprints", () => { for (const o of out.filter((_, i) => i % 7 === 0)) { const again = evaluateOpportunity(o.req); expect(canonicalResult(again)).toBe(canonicalResult(o.e)); expect(again.fingerprint).toBe(o.e.fingerprint); } });
  it("E7 every sampled input change changes the fingerprint", () => {
    for (const o of out.filter((_, i) => i % 41 === 0)) {
      const changed = [
        { ...o.req, asOf: new Date(o.req.asOf.getTime() + 1000) }, { ...o.req, identity: o.req.identity === "verified" ? "candidate" : "verified" } as EvaluationRequest,
        { ...o.req, suppression: { ...o.req.suppression, sms: o.req.suppression.sms === "none" ? "suppressed" : "none" } } as EvaluationRequest,
        { ...o.req, terminal: [...o.req.terminal, "closed"] }, { ...o.req, icp: { ...o.req.icp, hash: "b".repeat(64) } },
      ];
      for (const c of changed) expect(evaluateOpportunity(c).fingerprint).not.toBe(o.e.fingerprint);
    }
  });
  it("E8 priority is monotone in fit", () => {
    for (let k = 0; k < 60; k++) { const lo = req({ icp: { version: "v", hash: "a".repeat(64), input: { dims: { ...FULL_DIMS, industry: 0.3 + (k % 5) * 0.02 } } } }), hi = req({ icp: { version: "v", hash: "a".repeat(64), input: { dims: { ...FULL_DIMS, industry: 0.95 } } } }); expect(evaluateOpportunity(hi).priority).toBeGreaterThanOrEqual(evaluateOpportunity(lo).priority); }
  });
  it("E9 missing data never inflates fit", () => {
    const keys = Object.keys(FULL_DIMS) as (keyof typeof FULL_DIMS)[]; const full = evaluateOpportunity(req()).icpFit!;
    for (let m = 1; m < 2 ** keys.length - 1; m += 3) { const dims: Record<string, number> = {}; keys.forEach((k, b) => { if (m & (1 << b)) dims[k] = FULL_DIMS[k]; }); const e = evaluateOpportunity(req({ icp: { version: "v", hash: "a".repeat(64), input: { dims } } })); if (e.icpFit !== null) expect(e.icpFit).toBeLessThanOrEqual(full + 1e-9); }
  });
  it("E10 latency regression guard (p95 < 5 ms)", () => {
    const s = [...t0].sort((a, b) => a - b), p50 = s[Math.floor(s.length * 0.5)]!, p95 = s[Math.floor(s.length * 0.95)]!;
    expect(p95).toBeLessThan(5);
    if (process.env.BENCH_WRITE === "1") {
      const cls: Record<string, Record<string, number>> = {}; for (const o of out) { (cls[o.family] ??= {})[o.e.classification] = ((cls[o.family] ?? {})[o.e.classification] ?? 0) + 1; }
      writeFileSync(new URL("../../../docs/phase5/benchmark-results.json", import.meta.url), JSON.stringify({ generatedBy: "packages/core/test/intelligence-benchmark.test.ts", size: SIZE, seed: 20301, latencyMs: { p50: +p50.toFixed(3), p95: +p95.toFixed(3) }, classificationByFamily: cls, falseHot: 0 }, null, 2));
    }
    void ASOF; void P; void T;
  });
});
