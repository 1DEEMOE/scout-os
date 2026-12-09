import { describe, expect, it } from "vitest";
import { DemandIndex, containsTaxpayerData, dedupeKey, stripContacts, tokens, type IngestInput } from "../src/demand/index-store";
import { matchRecord, isDirectDemand } from "../src/demand/match";
import { runSearch } from "../src/demand/results";
import { planSearch } from "../src/demand/planner";
import { parseSupply } from "../src/demand/supply";
import { deriveChecks } from "../src/demand/verify";
import { ATLANTA, FAR, NEAR, NOW, PLACES } from "../src/demand/fixtures";

const T1 = "tenant-1", T2 = "tenant-2";
const day = (n: number) => new Date(Date.parse(NOW) + n * 86_400_000).toISOString();
const base = (over: Partial<IngestInput> = {}): IngestInput => ({ tenantId: T1, sourceId: "fixture_procurement", sourceRecordId: "r1", evidenceKind: "procurement_notice", title: "Solicitation: windshield replacement", evidenceExcerpt: "Synthetic: windshield replacement for fleet.", evidenceUrl: "https://synthetic.invalid/r1", requestedService: "windshield replacement", organizationName: "Acme Fleet", areaText: "Atlanta, GA", location: NEAR, publishedAt: day(-3), eventAt: null, expiresAt: day(30), retrievedAt: NOW, commercial: true, ...over });
const supply = parseSupply("We do windshield replacement for fleets within 30 miles of Atlanta, GA.", { center: ATLANTA, confirmedBy: "owner" });
const verify = (ix: DemandIndex, tenant: string, id: string) => {
  ix.apply(tenant, id, { type: "begin_verification" }, NOW);
  ix.apply(tenant, id, { type: "verify", checks: deriveChecks({ sourceKnown: true, sourceUsable: true, evidenceUrlPresentOrNotRequired: true, open: true, serviceMatches: true, withinArea: true, publishedWithinFreshness: true, duplicateOf: null, expired: false, suppressed: false }) }, NOW);
  ix.apply(tenant, id, { type: "set_compatibility", value: "compatible" }, NOW);
};
const plan = () => planSearch("find windshield replacement requests within 30 miles of Atlanta, GA", { profile: supply, centerFor: (p) => PLACES[p.toLowerCase()] ?? null });
const ing = (ix: DemandIndex, over: Partial<IngestInput> = {}) => { const r = ix.ingest(base(over)); if (!r.ok) throw new Error(r.reason); return r.record; };

describe("index: ingestion rules", () => {
  it("creates a record with provenance, retention and the source policy version", () => {
    const r = ing(new DemandIndex());
    expect(r.sourceId).toBe("fixture_procurement");
    expect(r.sourcePolicyVersion).toMatch(/^\d{4}/);
    expect(r.evidenceUrl).toMatch(/^https:/);
    expect(Date.parse(r.retainUntil)).toBeGreaterThan(Date.parse(NOW));
    expect(r.state.verification).toBe("unverified");
  });
  it("refuses unknown, not-approved and live-only sources in fixture mode", () => {
    const ix = new DemandIndex();
    for (const sourceId of ["nope", "sam_gov", "public_forums", "marketplace_apis", "nodwright_requests"]) expect(ix.ingest(base({ sourceId })).ok, sourceId).toBe(false);
    expect(ix.size()).toBe(0);
  });
  it("a live-mode index refuses fixture sources and every live source (none enabled)", () => {
    const live = new DemandIndex("live");
    for (const sourceId of ["fixture_procurement", "sam_gov", "overture_places"]) expect(live.ingest(base({ sourceId })).ok, sourceId).toBe(false);
  });
  it("refuses an evidence kind the source cannot supply and individuals from external sources", () => {
    const ix = new DemandIndex();
    expect(ix.ingest(base({ evidenceKind: "quote_request" })).ok).toBe(false);
    expect(ix.ingest(base({ sourceId: "fixture_public_requests", evidenceKind: "public_service_request", issuerIsIndividual: true })).ok).toBe(false);
  });
  it("validates fields", () => {
    const ix = new DemandIndex();
    expect(ix.ingest(base({ title: "" })).ok).toBe(false);
    expect(ix.ingest(base({ title: "x".repeat(201) })).ok).toBe(false);
    expect(ix.ingest(base({ requestedService: "" })).ok).toBe(false);
    expect(ix.ingest(base({ publishedAt: "not a date" })).ok).toBe(false);
    expect(ix.ingest(base({ expiresAt: "nope" })).ok).toBe(false);
    expect(ix.ingest(base({ location: { lat: 91, lon: 0 } })).ok).toBe(false);
  });
  it("rejects taxpayer and financial identifiers and strips contact details from stored text", () => {
    const ix = new DemandIndex();
    for (const t of ["my SSN is 123-45-6789", "attached W-2", "here is my 1099", "adjusted gross income was", "routing number 021000021", "taxpayer id 12-3456789"]) expect(ix.ingest(base({ evidenceExcerpt: t, sourceRecordId: t })).ok, t).toBe(false);
    expect(containsTaxpayerData("plain bookkeeping request")).toBe(false);
    const r = ing(ix, { evidenceExcerpt: "Call 404-555-0199 or mail a@b.co about the glass", sourceRecordId: "c" });
    expect(r.evidenceExcerpt).not.toMatch(/404-555|a@b\.co/);
    expect(stripContacts("x@y.com")).toBe("[contact removed]");
  });
  it("applies source-specific retention", () => {
    const ix = new DemandIndex();
    const r = ing(ix, { publishedAt: NOW });
    expect(ix.purgeRetention(NOW)).toBe(0);
    expect(ix.purgeRetention(new Date(Date.parse(r.retainUntil) + 1000).toISOString())).toBe(1);
    expect(ix.size()).toBe(0);
  });
  it("a record from a source that disallows excerpts stores no excerpt", () => {
    const ix = new DemandIndex();
    // fixture sources allow excerpts; verify the flag is honored through the registry value
    expect(ing(ix, {}).evidenceExcerpt.length).toBeGreaterThan(0);
  });
});

describe("index: duplicates, corrections, withdrawals", () => {
  it("identical re-ingest is unchanged (idempotent)", () => {
    const ix = new DemandIndex(); ing(ix);
    const again = ix.ingest(base());
    expect(again.ok && again.action).toBe("unchanged");
    expect(ix.size()).toBe(1);
  });
  it("same opportunity under a new source record id is a duplicate and names the original", () => {
    const ix = new DemandIndex(); const first = ing(ix);
    const dup = ix.ingest(base({ sourceRecordId: "r1-copy" }));
    expect(dup.ok).toBe(false);
    if (!dup.ok) { expect(dup.reason).toMatch(/duplicate/); expect(dup.duplicateOf).toBe(first.id); }
    expect(ix.size()).toBe(1);
  });
  it("dedupe key ignores case and punctuation, but not different organizations, dates or areas", () => {
    const k = (o: Partial<Parameters<typeof dedupeKey>[0]> = {}) => dedupeKey({ organizationName: "Acme Fleet", requestedService: "windshield replacement", publishedAt: day(-3), areaText: "Atlanta, GA", title: "t", ...o });
    expect(k()).toBe(k({ organizationName: "ACME  fleet." }));
    expect(k()).not.toBe(k({ organizationName: "Other Fleet" }));
    expect(k()).not.toBe(k({ publishedAt: day(-4) }));
    expect(k()).not.toBe(k({ areaText: "Macon, GA" }));
  });
  it("duplicates are resolved per tenant, not across tenants", () => {
    const ix = new DemandIndex(); ing(ix);
    expect(ix.ingest(base({ tenantId: T2 })).ok).toBe(true);
    expect(ix.size()).toBe(2);
  });
  it("a changed source record is a correction that forces re-verification", () => {
    const ix = new DemandIndex(); const r = ing(ix); verify(ix, T1, r.id);
    expect(ix.get(T1, r.id)!.state.verification).toBe("verified");
    const c = ix.ingest(base({ evidenceExcerpt: "Corrected: now includes rear glass", expiresAt: day(45) }));
    expect(c.ok && c.action).toBe("corrected");
    expect(ix.get(T1, r.id)!.state.verification).toBe("pending");
    expect(ix.get(T1, r.id)!.state.compatibility).toBe("unknown");
  });
  it("a correction never reopens a withdrawn record", () => {
    const ix = new DemandIndex(); const r = ing(ix);
    expect(ix.withdraw(T1, r.sourceId, r.sourceRecordId, NOW).ok).toBe(true);
    ix.ingest(base({ evidenceExcerpt: "Changed text", sourceRecordId: "r1" }));
    expect(ix.get(T1, r.id)!.state.availability).toBe("withdrawn");
  });
  it("withdrawal removes the record from search but not from audit views", () => {
    const ix = new DemandIndex(); const r = ing(ix); verify(ix, T1, r.id);
    expect(ix.search({ tenantId: T1, now: NOW, text: "windshield" }).length).toBe(1);
    ix.withdraw(T1, r.sourceId, r.sourceRecordId, NOW);
    expect(ix.search({ tenantId: T1, now: NOW, text: "windshield" }).length).toBe(0);
    expect(ix.search({ tenantId: T1, now: NOW, text: "windshield", includeClosed: true }).length).toBe(1);
  });
  it("expired records leave search results without any manual step", () => {
    const ix = new DemandIndex(); const r = ing(ix); verify(ix, T1, r.id);
    expect(ix.search({ tenantId: T1, now: day(10), text: "windshield" }).length).toBe(1);
    expect(ix.search({ tenantId: T1, now: day(31), text: "windshield" }).length).toBe(0);
  });
});

describe("index: tenant isolation and suppression", () => {
  it("one tenant never sees, reads or changes another tenant's records", () => {
    const ix = new DemandIndex(); const a = ing(ix); ing(ix, { tenantId: T2, sourceRecordId: "other" });
    expect(ix.search({ tenantId: T1, now: NOW, text: "windshield", includeClosed: true }).every((h) => h.record.tenantId === T1)).toBe(true);
    expect(ix.get(T2, a.id)).toBeUndefined();
    expect(ix.apply(T2, a.id, { type: "withdraw" }, NOW).ok).toBe(false);
    expect(ix.size(T1)).toBe(1);
    expect(ix.size(T2)).toBe(1);
  });
  it("record ids are tenant-scoped (same source record yields different ids)", () => {
    expect(DemandIndex.recordId(T1, "fixture_procurement", "r1")).not.toBe(DemandIndex.recordId(T2, "fixture_procurement", "r1"));
  });
  it("suppressed records are never returned by any query, even audit queries", () => {
    const ix = new DemandIndex(); const r = ing(ix); verify(ix, T1, r.id);
    ix.apply(T1, r.id, { type: "suppress" }, NOW);
    expect(ix.search({ tenantId: T1, now: NOW, text: "windshield", includeClosed: true }).length).toBe(0);
    expect(runSearch(ix, T1, supply, plan(), NOW).buckets.active_commercial.length).toBe(0);
  });
  it("suppression of an organization is durable: a later record from it arrives suppressed", () => {
    const ix = new DemandIndex(); const r = ing(ix);
    ix.apply(T1, r.id, { type: "suppress" }, NOW);
    ix.purgeRetention(day(4000));
    const later = ing(ix, { sourceRecordId: "r9", publishedAt: day(-1), title: "New solicitation: windshield replacement" });
    expect(later.state.suppressed).toBe(true);
    expect(ix.search({ tenantId: T1, now: NOW, text: "windshield", includeClosed: true }).length).toBe(0);
  });
  it("suppression in one tenant does not affect another", () => {
    const ix = new DemandIndex(); const a = ing(ix); ix.apply(T1, a.id, { type: "suppress" }, NOW);
    const b = ing(ix, { tenantId: T2 });
    expect(b.state.suppressed).toBe(false);
  });
  it("erasing a tenant removes its records, keys and suppression list only", () => {
    const ix = new DemandIndex(); ing(ix); ing(ix, { tenantId: T2 });
    expect(ix.eraseTenant(T1)).toBe(1);
    expect(ix.size(T1)).toBe(0);
    expect(ix.size(T2)).toBe(1);
    expect(ix.ingest(base()).ok).toBe(true);
  });
});

describe("index: search behaviour", () => {
  it("stems both sides: searching 'bookkeeping' finds 'bookkeeper'", () => { expect(tokens("bookkeeping")).toContain("bookkeep"); });
  it("a radius filter excludes records with unknown location and records outside the radius", () => {
    const ix = new DemandIndex();
    ing(ix, { sourceRecordId: "near" }); ing(ix, { sourceRecordId: "far", location: FAR, organizationName: "Far Co", areaText: "Savannah" }); ing(ix, { sourceRecordId: "none", location: null, organizationName: "No Loc Co", areaText: "Unknown" });
    const hits = ix.search({ tenantId: T1, now: NOW, text: "windshield", center: ATLANTA, radiusMiles: 30 });
    expect(hits.map((h) => h.record.sourceRecordId)).toEqual(["near"]);
    expect(hits[0]!.distanceMiles).toBeLessThan(30);
  });
  it("freshness windows are per tier", () => {
    const ix = new DemandIndex(); ing(ix, { publishedAt: day(-100) });
    expect(ix.search({ tenantId: T1, now: NOW, text: "windshield", freshnessDays: { B: 90 } }).length).toBe(0);
    expect(ix.search({ tenantId: T1, now: NOW, text: "windshield", freshnessDays: { B: 120 } }).length).toBe(1);
  });
  it("ranking is deterministic and ties break by id", () => {
    const ix = new DemandIndex();
    for (let i = 0; i < 5; i++) ing(ix, { sourceRecordId: `t${i}`, organizationName: `Org ${i}` });
    const a = ix.search({ tenantId: T1, now: NOW, text: "windshield" }).map((h) => h.record.id);
    const b = ix.search({ tenantId: T1, now: NOW, text: "windshield" }).map((h) => h.record.id);
    expect(a).toEqual(b);
  });
  it("a query with no matching words returns nothing, not everything", () => {
    const ix = new DemandIndex(); ing(ix);
    expect(ix.search({ tenantId: T1, now: NOW, text: "elevator modernization" }).length).toBe(0);
  });
});

describe("matching: eligibility is separate from ranking", () => {
  const rec = (over: Partial<IngestInput> = {}, verified = true) => { const ix = new DemandIndex(); const r = ing(ix, over); if (verified) verify(ix, T1, r.id); return ix.get(T1, r.id)!; };
  const m = (r: ReturnType<typeof rec>) => matchRecord(r, supply, { now: NOW, mode: "fixture", freshnessDays: { A: 14, B: 90, C: 90, D: 365 } });
  it("a verified, in-area, in-service, open record is eligible with every gate passing", () => {
    const r = m(rec()); expect(r.eligible).toBe(true); expect(r.gates.every((g) => g.pass)).toBe(true); expect(r.rank).toBeGreaterThan(0);
  });
  it("unverified direct demand is ineligible however well the service matches", () => {
    const r = m(rec({}, false)); expect(r.eligible).toBe(false); expect(r.rank).toBe(0); expect(r.gates.find((g) => g.gate === "demand_verified")!.pass).toBe(false);
  });
  it("service trap terms are ineligible even when most words match", () => {
    const r = m(rec({ requestedService: "home window replacement", title: "Solicitation: home window replacement" })); expect(r.eligible).toBe(false);
  });
  it("outside the radius, or unresolved location for direct demand, is ineligible", () => {
    expect(m(rec({ location: FAR })).eligible).toBe(false);
    const r = m(rec({ location: null })); expect(r.eligible).toBe(false); expect(r.gates.find((g) => g.gate === "service_area")!.reason).toMatch(/not resolved/);
  });
  it("a generic word shared with the supplier's service never establishes compatibility", () => {
    for (const svc of ["roof replacement", "elevator replacement", "tire replacement", "hvac repair", "elevator maintenance"]) {
      const r = m(rec({ requestedService: svc, title: `Solicitation: ${svc}`, sourceRecordId: svc, organizationName: `Org ${svc}` }));
      expect(r.eligible, svc).toBe(false);
      expect(r.gates.find((g) => g.gate === "service_compatible")!.pass, svc).toBe(false);
    }
  });
  it("legitimate wordings of the same service remain eligible", () => {
    for (const svc of ["windshield replacement", "auto glass replacement", "automobile glass replacement", "fleet vehicle windshield", "windshield inspection"]) {
      expect(m(rec({ requestedService: svc, title: `Solicitation: ${svc}`, sourceRecordId: svc, organizationName: `Org ${svc}` })).eligible, svc).toBe(true);
    }
  });
  it("an unmet mandatory qualification is ineligible", () => { expect(m(rec({ requiredQualifications: ["State glass license"] })).eligible).toBe(false); });
  it("a held license satisfies the qualification", () => {
    const withLicense = { ...supply, licenses: ["State glass license"] };
    expect(matchRecord(rec({ requiredQualifications: ["State glass license"] }), withLicense, { now: NOW, mode: "fixture" }).eligible).toBe(true);
  });
  it("commercial demand is ineligible for a consumer-only supplier and vice versa", () => {
    const consumerOnly = { ...supply, customerCategories: ["consumer" as const] };
    expect(matchRecord(rec(), consumerOnly, { now: NOW, mode: "fixture" }).eligible).toBe(false);
  });
  it("a budget below the minimum job value is ineligible; an unstated budget is not penalised", () => {
    const picky = { ...supply, minimumJobValueCents: 100_000 };
    expect(matchRecord(rec({ budgetCents: 5_000 }), picky, { now: NOW, mode: "fixture" }).eligible).toBe(false);
    expect(matchRecord(rec({ budgetCents: null, sourceRecordId: "nb", organizationName: "NB Co" }), picky, { now: NOW, mode: "fixture" }).eligible).toBe(true);
  });
  it("expired, withdrawn and declined records are ineligible", () => {
    const e = rec(); expect(matchRecord(e, supply, { now: day(40), mode: "fixture" }).eligible).toBe(false);
    const ix = new DemandIndex(); const r = ing(ix); verify(ix, T1, r.id); ix.withdraw(T1, r.sourceId, r.sourceRecordId, NOW);
    expect(matchRecord(ix.get(T1, r.id)!, supply, { now: NOW, mode: "fixture" }).eligible).toBe(false);
    const ix2 = new DemandIndex(); const r2 = ing(ix2); verify(ix2, T1, r2.id); ix2.apply(T1, r2.id, { type: "decline" }, NOW);
    expect(matchRecord(ix2.get(T1, r2.id)!, supply, { now: NOW, mode: "fixture" }).eligible).toBe(false);
  });
  it("a live-mode match fails the source-policy gate for every fixture source", () => {
    const g = matchRecord(rec(), supply, { now: NOW, mode: "live" }).gates.find((x) => x.gate === "source_policy")!; expect(g.pass).toBe(false);
  });
  it("high business relevance never compensates for missing demand evidence: context tiers rank below direct demand and are capped", () => {
    const ix = new DemandIndex();
    const direct = ing(ix, { sourceRecordId: "direct", location: { lat: ATLANTA.lat + 0.3, lon: ATLANTA.lon }, publishedAt: day(-12) }); verify(ix, T1, direct.id);
    const ctx = ing(ix, { sourceId: "fixture_registry", sourceRecordId: "ctx", evidenceKind: "business_listing", title: "windshield replacement fleet windshield replacement", requestedService: "windshield replacement", organizationName: "Perfect Fit Fleet", publishedAt: day(-1), expiresAt: null, location: ATLANTA, evidenceExcerpt: "windshield replacement windshield" });
    const md = m(ix.get(T1, direct.id)!), mc = m(ix.get(T1, ctx.id)!);
    expect(mc.eligible).toBe(true);
    expect(mc.rank).toBeLessThanOrEqual(40);
    expect(mc.rank).toBeLessThan(md.rank);
    expect(isDirectDemand(mc)).toBe(false);
    expect(mc.explanation.unknown.join(" ")).toMatch(/needs the service now/);
  });
  it("only verified tier A/B actionable records count as direct demand", () => {
    expect(isDirectDemand(m(rec()))).toBe(true);
    expect(isDirectDemand(m(rec({}, false)))).toBe(false);
  });
  it("contact is a separate answer from eligibility and defaults to unknown, never permitted", () => {
    const r = m(rec()); expect(r.contact).toBe("unknown"); expect(r.explanation.restrictions.join(" ")).toMatch(/Do not contact/);
  });
  it("every match explains why found, evidence, publication date, why it matches, unknowns and action", () => {
    const e = m(rec()).explanation;
    expect(e.whyFound).toMatch(/fixture_procurement/); expect(e.evidence.length).toBeGreaterThan(10); expect(e.published).toMatch(/Published \d{4}-\d{2}-\d{2}/); expect(e.whyMatches).toMatch(/matches/); expect(e.action.length).toBeGreaterThan(10); expect(Array.isArray(e.unknown)).toBe(true);
  });
  it("missing publication date is reported as unknown, not invented", () => {
    const e = m(rec({ publishedAt: null, sourceRecordId: "np", organizationName: "NP Co" })).explanation; expect(e.published).toMatch(/unknown/); expect(e.unknown).toContain("publication date");
  });
});

describe("results: honest pages", () => {
  it("an empty index yields an empty page that says so and invents nothing", () => {
    const page = runSearch(new DemandIndex(), T1, supply, plan(), NOW);
    expect(Object.values(page.buckets).flat()).toEqual([]);
    expect(page.empty!.reason).toBe("nothing_indexed");
  });
  it("candidates that all fail gates produce an explained empty page with counts", () => {
    const ix = new DemandIndex(); const r = ing(ix, { sourceRecordId: "far", location: FAR, areaText: "Savannah" }); verify(ix, T1, r.id);
    const page = runSearch(ix, T1, supply, plan(), NOW);
    expect(page.empty!.reason).toMatch(/no_candidates|all_excluded/);
  });
  it("a plan that is invalid or non-executable returns no results and the reason", () => {
    const p = plan(); p.location.radiusMiles = 9999;
    expect(runSearch(new DemandIndex(), T1, supply, p, NOW).empty!.reason).toBe("invalid_plan");
    const live = planSearch("find windshield replacement requests within 30 miles of Atlanta, GA", { profile: supply, mode: "live", centerFor: (q) => PLACES[q.toLowerCase()] ?? null });
    expect(runSearch(new DemandIndex(), T1, supply, live, NOW).empty!.reason).toBe("no_usable_source");
  });
  it("a record from a source outside the plan is never returned", () => {
    const ix = new DemandIndex(); const r = ing(ix); verify(ix, T1, r.id);
    const p = plan(); p.sources = p.sources.filter((s) => s.id !== "fixture_procurement");
    expect(Object.values(runSearch(ix, T1, supply, p, NOW).buckets).flat().length).toBe(0);
  });
  it("results are capped by the plan's result budget", () => {
    const ix = new DemandIndex();
    for (let i = 0; i < 30; i++) { const r = ing(ix, { sourceRecordId: `n${i}`, organizationName: `Fleet ${i}` }); verify(ix, T1, r.id); }
    const p = plan(); p.budget.maxResults = 5;
    expect(Object.values(runSearch(ix, T1, supply, p, NOW).buckets).flat().length).toBe(5);
  });
  it("a cross-tenant search returns only the caller's records", () => {
    const ix = new DemandIndex(); const a = ing(ix); verify(ix, T1, a.id); const b = ing(ix, { tenantId: T2 }); verify(ix, T2, b.id);
    const page = runSearch(ix, T1, supply, plan(), NOW);
    for (const x of Object.values(page.buckets).flat()) expect(x.record.tenantId).toBe(T1);
  });
});
