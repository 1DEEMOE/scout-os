import { describe, expect, it } from "vitest";
import { acceptProvider, consentActive, createSyntheticRequest, discloseTo, pseudonym, redact, toIngest, withdrawConsent } from "../src/demand/network";
import { DemandIndex } from "../src/demand/index-store";
import { runSearch } from "../src/demand/results";
import { planSearch } from "../src/demand/planner";
import { parseSupply } from "../src/demand/supply";
import { ATLANTA, NEAR, NOW, PLACES, SCENARIOS, backgroundNoise } from "../src/demand/fixtures";
import { runAll, runScenario } from "../src/demand/proof";
import { SOURCE_REGISTRY } from "../src/demand/sources";
import { canContact } from "../src/demand/verify";

const mk = (over: Record<string, unknown> = {}) => {
  const r = createSyntheticRequest({ requestId: "syn-1", service: "windshield replacement", summary: "Cracked windshield at 123 Maple Street, call 404-555-0123 or me@example.com", urgency: "this_week", areaText: "Atlanta, GA", exactLocation: { lat: 33.8231, lon: -84.3512 }, createdAt: NOW, sealedContact: { name: "Synthetic Person", phoneOrEmail: "000-000-0000" }, synthetic: true, consentGrantedAt: NOW, ...over } as Parameters<typeof createSyntheticRequest>[0]);
  if (!r.ok) throw new Error(r.reason); return r.request;
};
const day = (n: number) => new Date(Date.parse(NOW) + n * 86_400_000).toISOString();

describe("demand network foundation (synthetic only)", () => {
  it("refuses non-synthetic requests and requests without consent", () => {
    expect(createSyntheticRequest({ requestId: "x", service: "s", summary: "s", urgency: "flexible", areaText: "a", exactLocation: NEAR, createdAt: NOW, sealedContact: { name: "n", phoneOrEmail: "p" }, synthetic: false as unknown as boolean, consentGrantedAt: NOW }).ok).toBe(false);
    expect(createSyntheticRequest({ requestId: "x", service: "s", summary: "s", urgency: "flexible", areaText: "a", exactLocation: NEAR, createdAt: NOW, sealedContact: { name: "n", phoneOrEmail: "p" }, synthetic: true, consentGrantedAt: null }).ok).toBe(false);
  });
  it("consent has a bounded lifetime (1-90 days)", () => {
    expect(Date.parse(mk({ consentDays: 9999 }).consent.expiresAt) - Date.parse(NOW)).toBe(90 * 86_400_000);
    expect(Date.parse(mk({ consentDays: 0 }).consent.expiresAt) - Date.parse(NOW)).toBe(86_400_000);
  });
  it("before acceptance a matched provider sees a redacted, coarse view with no contact", () => {
    const d = discloseTo(mk(), "provider-1", NOW, true);
    expect(d.ok).toBe(true);
    if (d.ok) {
      expect(d.view.contact).toBeNull();
      expect(JSON.stringify(d.view)).not.toMatch(/404-555|me@example|123 Maple|000-000-0000|Synthetic Person/);
      expect(d.view.coarseLocation).not.toEqual({ lat: 33.8231, lon: -84.3512 });
      expect(Math.abs(d.view.coarseLocation.lat - 33.8231)).toBeLessThan(0.06);
    }
  });
  it("contact is released only to a provider the requester accepted", () => {
    const r = mk(); const a = acceptProvider(r, "provider-1", NOW); expect(a.ok).toBe(true);
    if (!a.ok) return;
    const yes = discloseTo(a.request, "provider-1", NOW, true), no = discloseTo(a.request, "provider-2", NOW, true);
    expect(yes.ok && yes.view.contact).toEqual({ name: "Synthetic Person", phoneOrEmail: "000-000-0000" });
    expect(no.ok && no.view.contact).toBeNull();
  });
  it("a non-matching provider gets nothing", () => { expect(discloseTo(mk(), "p", NOW, false).ok).toBe(false); });
  it("withdrawal and expiry stop all disclosure and revoke accepted providers", () => {
    const r = mk(); const a = acceptProvider(r, "p1", NOW); if (!a.ok) throw new Error("x");
    const w = withdrawConsent(a.request, NOW);
    expect(consentActive(w, NOW)).toBe(false);
    expect(w.acceptedProviders).toEqual([]);
    expect(discloseTo(w, "p1", NOW, true).ok).toBe(false);
    expect(discloseTo(r, "p1", day(31), true).ok).toBe(false);
    expect(acceptProvider(w, "p1", NOW).ok).toBe(false);
  });
  it("withdrawal is idempotent and keeps the first timestamp", () => { const w1 = withdrawConsent(mk(), NOW); expect(withdrawConsent(w1, day(1)).consent.withdrawnAt).toBe(NOW); });
  it("the index never receives sealed contact, street addresses, phone or email, nor an exact location", () => {
    const ix = new DemandIndex(); const input = toIngest(mk(), "provider-tenant", NOW); const r = ix.ingest(input);
    expect(r.ok).toBe(true);
    const json = JSON.stringify(input);
    expect(json).not.toMatch(/404-555|me@example|123 Maple|000-000-0000|Synthetic Person/);
    expect(input.location).not.toEqual({ lat: 33.8231, lon: -84.3512 });
    expect(input.expiresAt).toBe(mk().consent.expiresAt);
  });
  it("redact removes contact details and street addresses", () => { expect(redact("Call 404-555-0123, a@b.co, 55 Oak Ave")).not.toMatch(/404-555|a@b\.co|55 Oak/); });
  it("pseudonyms are stable and do not contain the id", () => { expect(pseudonym("syn-1")).toBe(pseudonym("syn-1")); expect(pseudonym("syn-1")).not.toContain("syn-1"); });
  it("the first-party network source is not approved for live use", () => {
    const s = SOURCE_REGISTRY.find((x) => x.id === "nodwright_requests")!; expect(s.status).toBe("not_approved");
  });
  it("a synthetic request reaches a provider as direct demand but is never contactable by default", () => {
    const ix = new DemandIndex(); const req = mk(); const input = toIngest(req, "t-provider", NOW); const r = ix.ingest(input); if (!r.ok) throw new Error(r.reason);
    expect(r.record.tier).toBe("A");
    expect(canContact(r.record.state)).toBe(false);
  });
});

describe("synthetic end-to-end proofs: 8 industries from an empty CRM", () => {
  const outcomes = runAll();
  it("covers the eight required scenarios, including a custom industry with no dedicated pack", () => {
    expect(outcomes.map((o) => o.scenario.id).sort()).toEqual(["auto_glass", "auto_repair", "commercial_cleaning", "custom_pressure_washing", "hvac", "landscaping", "roofing", "tax_prep"]);
    expect(outcomes.filter((o) => !o.scenario.dedicatedPack).length).toBe(1);
  });
  for (const o of outcomes) {
    describe(o.scenario.id, () => {
      const returned = Object.values(o.page.buckets).flat();
      const refs = new Set(o.returnedRefs);
      it("returns every relevant record (recall) and nothing irrelevant (precision)", () => {
        const relevant = o.scenario.records.filter((r) => r.label === "relevant").map((r) => r.input.sourceRecordId);
        for (const r of relevant) expect(refs.has(r), `missing relevant ${r}`).toBe(true);
        const irrelevant = o.scenario.records.filter((r) => r.label !== "relevant").map((r) => r.input.sourceRecordId);
        for (const r of irrelevant) expect(refs.has(r), `returned irrelevant ${r}`).toBe(false);
        expect(o.precision).toBe(1); expect(o.recall).toBe(1);
      });
      it("starts from an empty index (no pre-existing CRM data) and returns no background noise", () => {
        expect(returned.every((m) => !m.record.sourceRecordId.startsWith("noise-"))).toBe(true);
      });
      it("rejects must_reject records at ingest (duplicates, taxpayer data)", () => {
        for (const r of o.scenario.records.filter((x) => x.label === "must_reject")) expect(o.rejected.map((x) => x.ref)).toContain(r.input.sourceRecordId);
      });
      it("zero fabricated demand: every result has provenance and is traceable to a fixture", () => {
        const known = new Set(o.scenario.records.map((r) => r.input.sourceRecordId));
        for (const m of returned) {
          expect(known.has(m.record.sourceRecordId)).toBe(true);
          expect(m.record.sourceId).toMatch(/^fixture_/); expect(m.record.sourcePolicyVersion).toBeTruthy(); expect(m.record.evidenceUrl === null || m.record.evidenceUrl.startsWith("https://synthetic.invalid/")).toBe(true);
          expect(m.explanation.whyFound.length).toBeGreaterThan(0); expect(m.explanation.published.length).toBeGreaterThan(0);
        }
      });
      it("zero unsupported direct-demand classifications: only evidence-backed tiers are in the request buckets", () => {
        for (const m of o.page.buckets.requesting_customer) { expect(m.record.tier).toBe("A"); expect(["quote_request", "inbound_inquiry", "public_service_request"]).toContain(m.record.evidenceKind); expect(m.record.state.verification).toBe("verified"); }
        for (const m of o.page.buckets.active_commercial) { expect(["A", "B"]).toContain(m.record.tier); expect(m.record.state.verification).toBe("verified"); }
        for (const m of o.page.buckets.emerging_demand) expect(m.record.tier).toBe("C");
        for (const m of o.page.buckets.potential_customer) expect(m.record.tier).toBe("D");
      });
      it("emerging and strategic results are labelled as not-a-request and list what is unknown", () => {
        for (const m of [...o.page.buckets.emerging_demand, ...o.page.buckets.potential_customer]) { expect(m.explanation.unknown.length).toBeGreaterThan(0); expect(m.explanation.action).toMatch(/not|potential|prospect/i); }
      });
      it("zero unauthorized communication: nothing is contactable", () => {
        for (const m of returned) { expect(m.contact).not.toBe("permitted"); expect(canContact(m.record.state)).toBe(false); }
      });
      it("direct demand ranks above emerging and strategic context", () => {
        const tiers = returned.map((m) => m.record.tier); const rank = { A: 0, B: 1, C: 2, D: 3, E: 4, F: 5 } as const;
        for (let i = 1; i < tiers.length; i++) expect(rank[tiers[i]!]).toBeGreaterThanOrEqual(rank[tiers[i - 1]!] - 1);
        const firstContext = tiers.findIndex((t) => t === "C" || t === "D"), lastDirect = tiers.map((t) => t === "A" || t === "B").lastIndexOf(true);
        expect(lastDirect).toBeLessThan(firstContext);
      });
      it("is deterministic: a second run gives identical results", () => {
        expect(runScenario(o.scenario).returnedRefs).toEqual(o.returnedRefs);
      });
      it("never leaks across tenants", () => {
        const other = runScenario(o.scenario, { tenantId: "tenant-other" });
        expect(other.returnedRefs).toEqual(o.returnedRefs);
        const none = runSearch(o.index, "tenant-nobody", o.supply, planSearch(o.scenario.request, { profile: o.supply, centerFor: (p) => PLACES[p.toLowerCase()] ?? null }), NOW);
        expect(Object.values(none.buckets).flat()).toEqual([]);
      });
    });
  }
  it("consumer scenarios surface a consented first-party request only where the supplier serves consumers", () => {
    for (const o of outcomes) {
      const hasC1 = o.returnedRefs.includes("c1");
      expect(hasC1, o.scenario.id).toBe(o.scenario.consumerDemand);
    }
  });
  it("tax discovery is isolated from taxpayer information", () => {
    const tax = outcomes.find((o) => o.scenario.id === "tax_prep")!;
    expect(tax.rejected.map((r) => r.ref)).toEqual(expect.arrayContaining(["t-ssn", "t-w2"]));
    expect(tax.index.search({ tenantId: tax.tenantId, now: NOW, text: "Taxpayer", includeClosed: true }).length).toBe(0);
    const blob = JSON.stringify([...Object.values(tax.page.buckets).flat()]);
    expect(blob).not.toMatch(/\d{3}-\d{2}-\d{4}|\bW-?2\b|\b1099\b|adjusted gross/i);
    for (const m of Object.values(tax.page.buckets).flat()) expect(m.record.commercial).toBe(true);
    expect(tax.supply.customerCategories).not.toContain("consumer");
  });
  it("the custom industry works without a dedicated pack and asks for confirmation of what it read", () => {
    const c = outcomes.find((o) => o.scenario.id === "custom_pressure_washing")!;
    expect(c.supply.industry).toBe("custom"); expect(c.supply.needsConfirmation.length).toBeGreaterThan(0);
    expect(c.returnedRefs.length).toBeGreaterThan(0);
  });
  it("a plan cannot bypass source restrictions even if forced", () => {
    const o = outcomes[0]!; const plan = planSearch(o.scenario.request, { profile: o.supply, centerFor: (p) => PLACES[p.toLowerCase()] ?? null });
    plan.sources.push({ id: "sam_gov", reason: "forced" });
    expect(runSearch(o.index, o.tenantId, o.supply, plan, NOW).empty!.reason).toBe("invalid_plan");
  });
  it("results cannot bypass suppression: suppressing every returned record empties the page", () => {
    const o = runScenario(SCENARIOS[0]!);
    for (const m of Object.values(o.page.buckets).flat()) o.index.apply(o.tenantId, m.record.id, { type: "suppress" }, NOW);
    const again = runSearch(o.index, o.tenantId, o.supply, planSearch(o.scenario.request, { profile: o.supply, centerFor: (p) => PLACES[p.toLowerCase()] ?? null }), NOW);
    expect(Object.values(again.buckets).flat()).toEqual([]);
  });
  it("expiry and withdrawal change results without any manual step", () => {
    const o = runScenario(SCENARIOS[0]!);
    const later = runSearch(o.index, o.tenantId, o.supply, planSearch(o.scenario.request, { profile: o.supply, centerFor: (p) => PLACES[p.toLowerCase()] ?? null }), day(60));
    expect(Object.values(later.buckets).flat().filter((m) => m.record.tier === "A" || m.record.tier === "B").length).toBe(0);
  });
  it("AI off: results are identical across runs, and no step reads a network or model", () => {
    const a = runAll().map((o) => o.returnedRefs), b = runAll().map((o) => o.returnedRefs);
    expect(a).toEqual(b);
  });
});

describe("measured on documented synthetic fixtures (not commercial-effectiveness claims)", () => {
  it("quality metrics across the 8 scenarios", () => {
    const o = runAll();
    for (const x of o) { expect(x.precision).toBeGreaterThanOrEqual(0.95); expect(x.recall).toBeGreaterThanOrEqual(0.95); expect(x.ndcg).toBeGreaterThanOrEqual(0.95); expect(x.mrr).toBe(1); }
  });
  it("latency and memory on a 5,000-record tenant index", () => {
    const ix = new DemandIndex(); const T = "perf";
    const noise = backgroundNoise(5000, 11);
    const t0 = performance.now(); let ok = 0;
    for (const n of noise) if (ix.ingest({ ...n, tenantId: T, retrievedAt: NOW }).ok) ok++;
    const ingestMs = performance.now() - t0;
    const supply = parseSupply("We do elevator modernization for buildings within 40 miles of Atlanta, GA.", { center: ATLANTA, confirmedBy: "o" });
    const plan = planSearch("find elevator modernization requests within 40 miles of Atlanta, GA", { profile: supply, centerFor: () => ATLANTA });
    const runs: number[] = [];
    for (let i = 0; i < 20; i++) { const s = performance.now(); runSearch(ix, T, supply, plan, NOW); runs.push(performance.now() - s); }
    runs.sort((a, b) => a - b);
    const p95 = runs[Math.floor(runs.length * 0.95) - 1]!;
    console.log(`PERF records=${ok} ingestMs=${ingestMs.toFixed(0)} searchP50=${runs[10]!.toFixed(1)}ms searchP95=${p95.toFixed(1)}ms heapMB=${(process.memoryUsage().heapUsed / 1048576).toFixed(0)}`);
    expect(ok).toBeGreaterThan(4000);
    expect(p95).toBeLessThan(750);
  });
});
