import { DemandIndex, type IngestInput } from "./index-store";
import { deriveChecks } from "./verify";
import type { SupplyProfile } from "./types";

/**
 * SYNTHETIC demonstration records for a workspace that has no live demand sources connected. Everything here is invented: organizations are
 * fictional ("Example ... "), evidence URLs end in .invalid, and every source id is a `fixture_*` source that the registry refuses in live mode. The
 * records are built FROM the owner's confirmed services, so the demonstration shows what a result looks like for their business, and they include
 * deliberate traps (wrong service, outside the territory, expired, unverified) to show that nothing is shown just because a word matches.
 * Demonstration records are never written to a database and are never presented as discovery.
 */
export const DEMO_LABEL = "Synthetic demonstration data — invented examples, not live discovery";
const DAY = 86_400_000;
const at = (now: string, days: number) => new Date(Date.parse(now) + days * DAY).toISOString();

export interface DemoSpec { input: Omit<IngestInput, "tenantId" | "retrievedAt">; verify: boolean; why: string }

/** Offsets in degrees: ~0.07 lat ≈ 5 miles, ~1.7 lat ≈ 117 miles. */
export function demoSpecs(supply: SupplyProfile, now: string): DemoSpec[] {
  const c = supply.center; if (!c) return [];
  const near = { lat: c.lat + 0.07, lon: c.lon + 0.04 }, mid = { lat: c.lat + 0.12, lon: c.lon - 0.1 }, far = { lat: c.lat + 3.2, lon: c.lon + 3.2 };
  const svc = supply.services[0] ?? "service"; const svc2 = supply.services[1] ?? svc;
  const area = supply.areaText ?? "your service area";
  const base = (over: Partial<IngestInput> & { sourceRecordId: string; sourceId: string; evidenceKind: IngestInput["evidenceKind"] }): Omit<IngestInput, "tenantId" | "retrievedAt"> => ({
    title: `Example Co needs ${svc}`, evidenceExcerpt: `Invented notice: Example Co asks for ${svc}. This is demonstration data.`, evidenceUrl: `https://demo.invalid/${over.sourceRecordId}`,
    requestedService: svc, organizationName: "Example Co", areaText: area, location: near, publishedAt: at(now, -3), eventAt: null, expiresAt: at(now, 30), commercial: true, ...over,
  });
  const out: DemoSpec[] = [
    { why: "an organization asking for exactly this service nearby", verify: true, input: base({ sourceRecordId: "d-a1", sourceId: "fixture_public_requests", evidenceKind: "public_service_request", title: `Example Property Group requests ${svc}`, organizationName: "Example Property Group LLC", publishedAt: at(now, -2) }) },
    { why: "an open bid notice for this service in the territory", verify: true, input: base({ sourceRecordId: "d-b1", sourceId: "fixture_procurement", evidenceKind: "procurement_notice", title: `Solicitation: ${svc}`, organizationName: "Example County Facilities", publishedAt: at(now, -9), expiresAt: at(now, 24) }) },
    { why: "a recently registered business that will likely need related work (emerging, not a request)", verify: true, input: base({ sourceRecordId: "d-c1", sourceId: "fixture_registry", evidenceKind: "new_business_record", title: "Example Startup Inc. registered a new business", requestedService: svc2, organizationName: "Example Startup Inc.", location: mid, publishedAt: at(now, -18), expiresAt: null }) },
    { why: "an established business that fits the customer profile (strategic prospect, no stated need)", verify: true, input: base({ sourceRecordId: "d-d1", sourceId: "fixture_registry", evidenceKind: "business_listing", title: "Example Logistics listing", requestedService: svc2, organizationName: "Example Logistics Group", publishedAt: at(now, -50), expiresAt: null }) },
    // Traps: each must be left out, and the page says why.
    { why: "TRAP: outside the service territory", verify: true, input: base({ sourceRecordId: "d-x1", sourceId: "fixture_procurement", evidenceKind: "procurement_notice", title: `Solicitation: ${svc} (distant)`, organizationName: "Example Far Authority", location: far, areaText: "Far away" }) },
    { why: "TRAP: a different service that shares a word", verify: true, input: base({ sourceRecordId: "d-x2", sourceId: "fixture_procurement", evidenceKind: "procurement_notice", title: "Solicitation: office furniture delivery", requestedService: "office furniture delivery", organizationName: "Example Furnishings Dept", evidenceExcerpt: "Invented notice: office furniture delivery." }) },
    { why: "TRAP: the notice already closed", verify: true, input: base({ sourceRecordId: "d-x3", sourceId: "fixture_procurement", evidenceKind: "procurement_notice", title: `Solicitation: ${svc} (closed)`, organizationName: "Example Closed Co", publishedAt: at(now, -40), expiresAt: at(now, -2) }) },
    { why: "TRAP: evidence not yet verified", verify: false, input: base({ sourceRecordId: "d-x4", sourceId: "fixture_procurement", evidenceKind: "procurement_notice", title: `Solicitation: ${svc} (unverified)`, organizationName: "Example Unverified Inc" }) },
  ];
  return out;
}

/** Build an in-memory index of the demonstration records for one workspace. Fixture-mode only; refuses to exist in live mode. */
export function buildDemoIndex(supply: SupplyProfile, tenantId: string, now: string): DemandIndex {
  const idx = new DemandIndex("fixture");
  const checks = deriveChecks({ sourceKnown: true, sourceUsable: true, evidenceUrlPresentOrNotRequired: true, open: true, serviceMatches: true, withinArea: true, publishedWithinFreshness: true, duplicateOf: null, expired: false, suppressed: false });
  for (const s of demoSpecs(supply, now)) {
    const r = idx.ingest({ ...s.input, tenantId, retrievedAt: now });
    if (!r.ok) continue;
    if (s.verify) { idx.apply(tenantId, r.record.id, { type: "begin_verification" }, now); idx.apply(tenantId, r.record.id, { type: "verify", checks }, now); }
    idx.apply(tenantId, r.record.id, { type: "set_compatibility", value: "compatible" }, now);
  }
  return idx;
}
