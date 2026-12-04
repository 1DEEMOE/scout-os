import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, decayFactor, evaluateLead, withConfig, type IntentSignal, type SignalKind } from "../src/lead-engine/intelligence";

const now = new Date("2026-12-04T12:00:00Z");
const ago = (d: number) => new Date(now.getTime() - d * 86_400_000);
const sig = (id: string, kind: SignalKind, days: number, verified = true): IntentSignal => ({ id, kind, at: ago(days), source: "test source", verified, evidence: `${kind} evidence` });
const goodContact = { emailVerified: true, phoneVerified: true, hasWebsite: true, hasAddress: true, consent: { email: true }, dataAgeDays: 10 };
const strongFit = { dims: { industry: 1, serviceRelevance: 0.9, geography: 1, businessType: 0.9, size: 0.8, valuePotential: 0.8 } };
const run = (o: Partial<Parameters<typeof evaluateLead>[0]> & { signals: IntentSignal[] }) => evaluateLead({ icp: strongFit, contact: goodContact, now, ...o });

describe("three separate scores", () => {
  it("strong fit with NO intent is never hot", () => {
    const r = run({ signals: [] });
    expect(r.icpFit).toBeGreaterThan(80);
    expect(r.intent).toBe(0);
    expect(r.classification).toBe("nurture");
    expect(r.reasons.join(" ")).toMatch(/never makes a lead hot/);
  });
  it("strong fit + fresh verified quote request is hot with traceable contributions", () => {
    const r = run({ signals: [sig("s1", "quote_request", 0.5)] });
    expect(r.classification).toBe("hot");
    expect(r.confidence).toBe("high");
    expect(r.contributions[0]).toMatchObject({ signalId: "s1", verified: true });
    expect(r.reasons.join(" ")).toMatch(/quote request/);
  });
  it("public permit alone is capped and cannot be hot", () => {
    const r = run({ signals: [sig("p1", "permit", 1), sig("p2", "construction_project", 1), sig("p3", "business_expansion", 1)] });
    expect(r.intent).toBeLessThanOrEqual(DEFAULT_CONFIG.publicIntentCap);
    expect(r.classification).not.toBe("hot");
  });
  it("unverified signals count far less and cannot make a lead hot", () => {
    const v = run({ signals: [sig("a", "quote_request", 0.5, true)] });
    const u = run({ signals: [sig("a", "quote_request", 0.5, false)] });
    expect(u.intent).toBeLessThan(v.intent);
    expect(u.classification).not.toBe("hot");
  });
  it("old evidence decays to history; future-dated evidence is ignored", () => {
    expect(run({ signals: [sig("o", "quote_request", 60)] }).classification).not.toBe("hot");
    expect(run({ signals: [sig("f", "quote_request", -3)] }).intent).toBe(0);
  });
  it("duplicate signal ids count once", () => {
    const one = run({ signals: [sig("x", "reply", 1)] });
    const two = run({ signals: [sig("x", "reply", 1), sig("x", "reply", 1)] });
    expect(two.intent).toBe(one.intent);
  });
  it("repeated distinct evidence helps with diminishing returns, never above 100", () => {
    const a = run({ signals: [sig("1", "reply", 1)] }).intent;
    const b = run({ signals: [sig("1", "reply", 1), sig("2", "quote_request", 1)] }).intent;
    const c = run({ signals: Array.from({ length: 12 }, (_, i) => sig(`m${i}`, "reply", 0.2)) }).intent;
    expect(b).toBeGreaterThan(a);
    expect(c).toBeLessThanOrEqual(100);
  });
});

describe("negative signals, exclusions, unknowns", () => {
  it.each(["unsubscribe", "do_not_contact", "rejection", "closed_business", "duplicate", "disqualified", "invalid_contact"] as const)("%s makes it unqualified", (k) => {
    const r = run({ signals: [sig("q", "quote_request", 0.2), sig("n", k, 0.1)] });
    expect(r.classification).toBe("unqualified");
  });
  it("unsubscribe / DNC / invalid blocks automatic contact and zeroes contactability", () => {
    const r = run({ signals: [sig("n", "unsubscribe", 1)] });
    expect(r.contactBlocked).toBe(true);
    expect(r.contactability).toBe(0);
  });
  it("exclusion rule hit is unqualified whatever the score", () => {
    expect(run({ icp: { ...strongFit, excludedBy: ["individual consumers"] }, signals: [sig("s", "quote_request", 0.1)] }).classification).toBe("unqualified");
  });
  it("no fit information is NEW, not scored as a match or a miss", () => {
    const r = run({ icp: { dims: {} }, signals: [] });
    expect(r.icpFit).toBeNull();
    expect(r.classification).toBe("new");
  });
  it("unknown dimensions are skipped rather than counted as zero", () => {
    const r = run({ icp: { dims: { industry: 1, size: null } }, signals: [] });
    expect(r.icpFit).toBe(100);
  });
  it("poor fit is unqualified", () => {
    expect(run({ icp: { dims: { industry: 0.1, serviceRelevance: 0.1, geography: 0 } }, signals: [sig("s", "quote_request", 0.1)] }).classification).toBe("unqualified");
  });
  it("no consent and no channel produce warnings, not permission", () => {
    const r = run({ contact: { dataAgeDays: 400 }, signals: [sig("s", "quote_request", 0.1)] });
    expect(r.warnings.join(" ")).toMatch(/No recorded consent/);
    expect(r.warnings.join(" ")).toMatch(/No verified contact channel/);
    expect(r.warnings.join(" ")).toMatch(/over a year/);
  });
});

describe("industry-adaptive decay and determinism", () => {
  it("a permit stays relevant much longer than a pricing-page visit", () => {
    const permit = decayFactor(20, "permit", DEFAULT_CONFIG);
    const visit = decayFactor(20, "pricing_visit", DEFAULT_CONFIG);
    expect(permit).toBeGreaterThan(visit);
  });
  const industries: [string, SignalKind, number][] = [
    ["hvac: commercial permit", "permit", 14],
    ["tax pro: new registration", "new_registration", 20],
    ["auto glass fleet: rfp", "rfp", 10],
    ["law firm: contact form", "contact_form", 2],
    ["restaurant supplier: expansion", "business_expansion", 25],
  ];
  it.each(industries)("%s is scored by its own signal profile", (_n, kind, days) => {
    const r = run({ signals: [sig("i", kind, days)] });
    expect(r.contributions).toHaveLength(1);
    expect(r.intent).toBeGreaterThan(0);
  });
  it("per-industry config changes outcomes: stricter hot threshold, longer permit durability", () => {
    const sigs = [sig("c", "contact_form", 5)];
    const loose = run({ signals: sigs, config: withConfig({ thresholds: { hotIcp: 60, hotIntent: 30, warmIcp: 45, warmIntent: 25 } }) });
    const strict = run({ signals: sigs, config: withConfig({ thresholds: { hotIcp: 60, hotIntent: 90, warmIcp: 45, warmIntent: 25 } }) });
    expect(loose.classification).toBe("hot");
    expect(strict.classification).toBe("warm");
    const longPermit = decayFactor(30, "permit", withConfig({ durabilityOverrides: { permit: 10 } }));
    expect(longPermit).toBeGreaterThan(decayFactor(30, "permit", DEFAULT_CONFIG));
  });
  it("is deterministic and order-independent for identical input", () => {
    const a = [sig("1", "reply", 1), sig("2", "pricing_visit", 2), sig("3", "permit", 5)];
    const r1 = run({ signals: a });
    const r2 = run({ signals: [...a].reverse() });
    expect(r2.intent).toBe(r1.intent);
    expect(r2.opportunity).toBe(r1.opportunity);
    expect(JSON.stringify(run({ signals: a }))).toBe(JSON.stringify(r1));
  });
  it("changing score weights changes opportunity but not the separate scores", () => {
    const sigs = [sig("1", "reply", 1)];
    const base = run({ signals: sigs });
    const alt = run({ signals: sigs, config: withConfig({ weights: { icp: 0.1, intent: 0.8, contactability: 0.1 } }) });
    expect(alt.icpFit).toBe(base.icpFit);
    expect(alt.intent).toBe(base.intent);
    expect(alt.opportunity).not.toBe(base.opportunity);
  });
});
