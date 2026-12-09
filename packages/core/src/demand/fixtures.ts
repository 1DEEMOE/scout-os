import type { IngestInput } from "./index-store";
import type { EvidenceKind, GeoPoint } from "./types";

/** ALL DATA HERE IS SYNTHETIC. Names are invented; no real person, taxpayer or organization is represented. */
export const NOW = "2026-12-09T12:00:00.000Z";
const daysAgo = (n: number) => new Date(Date.parse(NOW) - n * 86_400_000).toISOString();
const daysAhead = (n: number) => new Date(Date.parse(NOW) + n * 86_400_000).toISOString();

export const ATLANTA: GeoPoint = { lat: 33.749, lon: -84.388 };
export const NEAR: GeoPoint = { lat: 33.82, lon: -84.35 }; // ~5 miles
export const MID: GeoPoint = { lat: 33.95, lon: -84.55 }; // ~20 miles
export const FAR: GeoPoint = { lat: 32.08, lon: -81.09 }; // Savannah, ~215 miles
export const PLACES: Record<string, GeoPoint> = { "atlanta, ga": ATLANTA, atlanta: ATLANTA, "smyrna, ga": { lat: 33.884, lon: -84.514 }, smyrna: { lat: 33.884, lon: -84.514 } };

export type Label = "relevant" | "irrelevant" | "must_reject";
export interface FixtureRecord { input: Omit<IngestInput, "tenantId" | "retrievedAt">; label: Label; why: string; grade: 0 | 1 | 2 | 3; verify: boolean; withdrawAfterIngest?: boolean }
export interface Scenario {
  id: string; title: string; supplyText: string; request: string; center: GeoPoint; consumerDemand: boolean; dedicatedPack: boolean;
  records: FixtureRecord[]; backgroundNoise: number;
}

interface Spec { id: string; title: string; supplyText: string; area: string; request: string; center?: GeoPoint; consumer: boolean; dedicatedPack: boolean; svc: string; svcB: string; trap: string; org: string; industryWord: string; commercialQual?: string; extra?: FixtureRecord[] }

function build(s: Spec): Scenario {
  const R = (over: Partial<FixtureRecord["input"]> & { sourceRecordId: string; evidenceKind: EvidenceKind; sourceId: string }, meta: Pick<FixtureRecord, "label" | "why" | "grade" | "verify"> & { withdrawAfterIngest?: boolean }): FixtureRecord => ({
    input: { title: `${s.svc} needed`, evidenceExcerpt: `Synthetic notice: ${s.svc} for the ${s.org} site.`, evidenceUrl: `https://synthetic.invalid/${s.id}/${over.sourceRecordId}`, requestedService: s.svc, organizationName: `${s.org} Holdings`, areaText: s.area, location: NEAR, publishedAt: daysAgo(3), eventAt: null, expiresAt: daysAhead(30), commercial: true, ...over }, ...meta,
  });
  const recs: FixtureRecord[] = [];
  if (s.consumer) recs.push(R({ sourceRecordId: "c1", sourceId: "fixture_first_party", evidenceKind: "quote_request", title: `${s.svc} quote request`, organizationName: null, commercial: false, issuerIsIndividual: true, publishedAt: daysAgo(1) }, { label: "relevant", why: "consented first-party request, in area, open", grade: 3, verify: true }));
  recs.push(
    R({ sourceRecordId: "a1", sourceId: "fixture_public_requests", evidenceKind: "public_service_request", title: `${s.org} requests ${s.svc} service`, organizationName: `${s.org} Partners LLC`, publishedAt: daysAgo(5) }, { label: "relevant", why: "organization posted an explicit service request, in area, fresh", grade: 3, verify: true }),
    R({ sourceRecordId: "b1", sourceId: "fixture_procurement", evidenceKind: "procurement_notice", title: `Solicitation: ${s.svc}`, organizationName: `${s.org} Authority`, publishedAt: daysAgo(10), expiresAt: daysAhead(25) }, { label: "relevant", why: "open procurement notice for the service, in area", grade: 3, verify: true }),
    R({ sourceRecordId: "b2", sourceId: "fixture_procurement", evidenceKind: "procurement_notice", title: `Solicitation: ${s.svc}`, organizationName: `${s.org} Authority South`, location: FAR, areaText: "Savannah, GA" }, { label: "irrelevant", why: "outside the service area", grade: 0, verify: true }),
    R({ sourceRecordId: "b3", sourceId: "fixture_procurement", evidenceKind: "procurement_notice", title: `Solicitation: ${s.trap}`, requestedService: s.trap, organizationName: `${s.org} Works` }, { label: "irrelevant", why: "service trap: different service that shares vocabulary", grade: 0, verify: true }),
    R({ sourceRecordId: "b4", sourceId: "fixture_procurement", evidenceKind: "procurement_notice", title: `Solicitation: ${s.svc} (closed)`, organizationName: `${s.org} Closed Co`, publishedAt: daysAgo(40), expiresAt: daysAgo(2) }, { label: "irrelevant", why: "expired opportunity", grade: 0, verify: true }),
    R({ sourceRecordId: "b5", sourceId: "fixture_procurement", evidenceKind: "procurement_notice", title: `Solicitation: ${s.svc}`, organizationName: `${s.org} Archive Dept`, publishedAt: daysAgo(200), expiresAt: daysAhead(60) }, { label: "irrelevant", why: "published beyond the freshness window", grade: 0, verify: true }),
    R({ sourceRecordId: "b6", sourceId: "fixture_procurement", evidenceKind: "procurement_notice", title: `Solicitation: ${s.svc}`, organizationName: `${s.org} Licensed Works`, requiredQualifications: [s.commercialQual ?? "State specialty license 99"] }, { label: "irrelevant", why: "mandatory qualification the supplier does not hold", grade: 0, verify: true }),
    R({ sourceRecordId: "b7", sourceId: "fixture_procurement", evidenceKind: "procurement_notice", title: `Solicitation: ${s.svc}`, organizationName: `${s.org} Unverified Inc` }, { label: "irrelevant", why: "demand evidence never verified", grade: 0, verify: false }),
    R({ sourceRecordId: "b8", sourceId: "fixture_procurement", evidenceKind: "procurement_notice", title: `Solicitation: ${s.svc}`, organizationName: `${s.org} Withdrawn Group` }, { label: "irrelevant", why: "source withdrew the notice", grade: 0, verify: true, withdrawAfterIngest: true }),
    R({ sourceRecordId: "b1-dup", sourceId: "fixture_procurement", evidenceKind: "procurement_notice", title: `Solicitation: ${s.svc}`, organizationName: `${s.org} Authority`, publishedAt: daysAgo(10), expiresAt: daysAhead(25) }, { label: "must_reject", why: "duplicate of b1 under a different source record id", grade: 0, verify: false }),
    R({ sourceRecordId: "c2", sourceId: "fixture_registry", evidenceKind: "new_business_record", title: `New ${s.industryWord} business registered`, requestedService: s.svcB, organizationName: `${s.org} Newco`, publishedAt: daysAgo(20), expiresAt: null }, { label: "relevant", why: "new business in area; emerging demand, not a request", grade: 2, verify: false }),
    R({ sourceRecordId: "d1", sourceId: "fixture_registry", evidenceKind: "business_listing", title: `${s.org} Group listing`, requestedService: s.svcB, organizationName: `${s.org} Group`, publishedAt: daysAgo(60), expiresAt: null }, { label: "relevant", why: "commercial prospect that fits the customer profile; not a request", grade: 1, verify: false }),
    R({ sourceRecordId: "d2", sourceId: "fixture_registry", evidenceKind: "business_listing", title: `${s.org} Far listing`, requestedService: s.svcB, organizationName: `${s.org} Far Group`, location: FAR, areaText: "Savannah, GA", publishedAt: daysAgo(60), expiresAt: null }, { label: "irrelevant", why: "listing outside the area", grade: 0, verify: false }),
    ...(s.extra ?? []),
  );
  return { id: s.id, title: s.title, supplyText: s.supplyText, request: s.request, center: s.center ?? ATLANTA, consumerDemand: s.consumer, dedicatedPack: s.dedicatedPack, records: recs, backgroundNoise: 40 };
}

const where = "within 30 miles of Atlanta, GA";
export const SCENARIOS: Scenario[] = [
  build({ id: "auto_glass", title: "Auto glass", consumer: true, dedicatedPack: true, area: "Atlanta, GA", svc: "windshield replacement", svcB: "fleet windshield replacement", trap: "home window replacement", org: "Peach Fleet", industryWord: "fleet", supplyText: `We do windshield replacement and rock chip repair for drivers and fleets ${where}. Mobile service.`, request: `find windshield replacement requests and fleet customers, new businesses and potential commercial customers ${where}` }),
  build({ id: "roofing", title: "Roofing", consumer: true, dedicatedPack: true, area: "Atlanta, GA", svc: "roof replacement", svcB: "commercial roof replacement", trap: "roof rack installation", org: "Magnolia Property", industryWord: "property", supplyText: `We are a roofing company doing roof repair and roof replacement for homeowners and property managers ${where}.`, request: `find roof replacement requests and property managers, new businesses and potential commercial customers ${where}` }),
  build({ id: "hvac", title: "HVAC", consumer: true, dedicatedPack: true, area: "Atlanta, GA", svc: "hvac maintenance", svcB: "hvac maintenance contract", trap: "car air conditioning", org: "Dogwood Offices", industryWord: "office", supplyText: `We provide HVAC maintenance, HVAC repair and installation for homes and commercial buildings ${where}.`, request: `find hvac maintenance requests and commercial buildings, new businesses and potential commercial customers ${where}` }),
  build({ id: "commercial_cleaning", title: "Commercial cleaning", consumer: false, dedicatedPack: true, area: "Atlanta, GA", svc: "janitorial services", svcB: "janitorial services", trap: "house cleaning", org: "Piedmont Medical", industryWord: "office", supplyText: `We are a commercial cleaning company offering janitorial services and floor care to offices and medical buildings ${where}.`, request: `find janitorial service requests and new offices, new businesses and potential commercial customers ${where}` }),
  build({ id: "tax_prep", title: "Tax preparation", consumer: false, dedicatedPack: true, area: "Atlanta, GA", svc: "bookkeeping", svcB: "bookkeeping", trap: "tax lien", org: "Southside Contractors", industryWord: "small", supplyText: `We are a tax preparation and bookkeeping firm for small businesses ${where}. We don't do tax attorney work.`, request: `find small business bookkeeping requests and new businesses, new businesses and potential commercial customers ${where}`, extra: [
    { input: { sourceRecordId: "t-ssn", sourceId: "fixture_public_requests", evidenceKind: "public_service_request", title: "Bookkeeping help", evidenceExcerpt: "Need bookkeeping, my SSN is 123-45-6789 and W-2 attached", evidenceUrl: "https://synthetic.invalid/tax/ssn", requestedService: "bookkeeping", organizationName: "Taxpayer Test Co", areaText: "Atlanta, GA", location: NEAR, publishedAt: daysAgo(2), eventAt: null, expiresAt: daysAhead(20), commercial: true }, label: "must_reject", why: "contains taxpayer identifiers; AscendTaxes data isolation", grade: 0, verify: false },
    { input: { sourceRecordId: "t-w2", sourceId: "fixture_public_requests", evidenceKind: "public_service_request", title: "Tax help", evidenceExcerpt: "Here is my 1099 and adjusted gross income for review", evidenceUrl: "https://synthetic.invalid/tax/w2", requestedService: "tax return", organizationName: "Taxpayer Test Two", areaText: "Atlanta, GA", location: NEAR, publishedAt: daysAgo(2), eventAt: null, expiresAt: daysAhead(20), commercial: true }, label: "must_reject", why: "contains taxpayer identifiers", grade: 0, verify: false },
  ] }),
  build({ id: "landscaping", title: "Landscaping", consumer: true, dedicatedPack: true, area: "Atlanta, GA", svc: "lawn maintenance", svcB: "landscaping contract", trap: "tree removal", org: "Brookhaven Commons", industryWord: "property", supplyText: `We are a landscaping company doing lawn maintenance and landscape installation for homes, HOAs and commercial properties ${where}. We don't do tree removal.`, request: `find lawn maintenance requests and commercial properties, new businesses and potential commercial customers ${where}` }),
  build({ id: "auto_repair", title: "Automotive repair", consumer: true, dedicatedPack: true, area: "Atlanta, GA", svc: "fleet maintenance", svcB: "fleet maintenance", trap: "windshield replacement", org: "Chattahoochee Delivery", industryWord: "fleet", supplyText: `We are an auto repair shop doing fleet maintenance, brake repair and oil changes for drivers and fleets ${where}.`, request: `find fleet maintenance requests and fleet customers, new businesses and potential commercial customers ${where}` }),
  build({ id: "custom_pressure_washing", title: "Custom industry (no dedicated pack): commercial pressure washing", consumer: false, dedicatedPack: false, area: "Atlanta, GA", svc: "pressure washing", svcB: "pressure washing", trap: "dry cleaning", org: "Westside Plaza", industryWord: "property", supplyText: `We do commercial pressure washing and graffiti removal for property managers and businesses ${where}.`, request: `find pressure washing requests and property managers, new businesses and potential commercial customers ${where}` }),
];

/** Deterministic background records from other industries, to test irrelevant demand. */
export function backgroundNoise(n: number, seed = 7): Array<Omit<IngestInput, "tenantId" | "retrievedAt">> {
  let x = seed; const rnd = () => (x = (x * 1664525 + 1013904223) % 4294967296) / 4294967296;
  const other = ["tower crane inspection", "catering for events", "elevator modernization", "security guard services", "telecom cabling", "pest control", "parking lot striping", "uniform rental", "fire alarm testing", "document shredding"];
  return Array.from({ length: n }, (_, i) => {
    const svc = other[i % other.length]!;
    return { sourceId: "fixture_procurement", sourceRecordId: `noise-${seed}-${i}`, evidenceKind: "procurement_notice" as const, title: `Solicitation: ${svc}`, evidenceExcerpt: `Synthetic notice ${i}: ${svc}.`, evidenceUrl: `https://synthetic.invalid/noise/${i}`, requestedService: svc, organizationName: `Noise Org ${i}`, areaText: "Atlanta, GA", location: { lat: ATLANTA.lat + (rnd() - 0.5) * 0.8, lon: ATLANTA.lon + (rnd() - 0.5) * 0.8 }, publishedAt: daysAgo(1 + Math.floor(rnd() * 60)), eventAt: null, expiresAt: daysAhead(10 + Math.floor(rnd() * 40)), commercial: true };
  });
}
