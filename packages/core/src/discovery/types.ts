/**
 * Live Opportunity Engine, Wave 1a: discovery core types. Pure data, no I/O.
 *
 * The central rule: a discovered business says "this business exists near you", never "this business wants to buy".
 * `intent` is therefore the literal `null` in the type, so no code path can attach intent to a discovery candidate.
 */
export const OPPORTUNITY_TYPES = ["general_prospect", "potential_commercial_account"] as const;
export type DiscoveryOpportunityType = (typeof OPPORTUNITY_TYPES)[number];

export type LicenseId = "CDLA-Permissive-2.0" | "Apache-2.0";

/** One normalized place, every field copied or derived from the source record. Absent in the source stays null. */
export interface DiscoveredPlace {
  sourceId: "overture_places";
  sourceRecordId: string;
  name: string;
  /** Category labels exactly as the source gave them (primary first, then hierarchy and alternates), deduplicated. */
  categoryLabels: string[];
  categoryPrimary: string | null;
  lat: number;
  lon: number;
  street: string | null;
  locality: string | null;
  region: string | null;
  postcode: string | null;
  country: string | null;
  /** Business listing phone and website only. Emails and social handles are deliberately dropped (data minimization). */
  phone: string | null;
  website: string | null;
  confidence: number | null;
  /** "open", "permanently_closed", ... or null when the source does not say. */
  operatingStatus: string | null;
  datasets: string[];
  license: LicenseId;
  updateTime: string | null;
}

export type PlaceRejectReason =
  | "not_an_object" | "missing_id" | "missing_name" | "bad_coordinates" | "license_unknown";

export type NormalizeResult = { ok: true; place: DiscoveredPlace } | { ok: false; reason: PlaceRejectReason };

export interface Evidence {
  sourceId: "overture_places";
  sourceRecordId: string;
  release: string;
  license: LicenseId;
  datasets: string[];
  sourceConfidence: number | null;
  updateTime: string | null;
  matchedLabel: string | null;
}

export type ContactState = "discovered";
export interface DiscoveredContact { value: string; state: ContactState }

export interface DiscoveryCandidate {
  dedupeKey: string;
  kind: "organization";
  name: string;
  address: { street: string | null; locality: string | null; region: string | null; postcode: string | null };
  lat: number;
  lon: number;
  distanceMiles: number;
  opportunityType: DiscoveryOpportunityType;
  /** Attributes in the vocabulary the ICP fit calculation reads (`industry`, `customer_category`). */
  attributes: Record<string, string>;
  /** Always null: public place data cannot establish buying intent. */
  intent: null;
  phone: DiscoveredContact | null;
  website: string | null;
  evidence: Evidence[];
  whyThisMatters: string;
  unknowns: string[];
}

export type ScanStatus = "succeeded" | "partial" | "failed";
export interface ScanCounters {
  rowsRead: number; malformed: number; unlicensed: number; closed: number; outOfArea: number;
  noCategoryMatch: number; excluded: number; belowConfidence: number; duplicates: number; rememberedRejections: number; emitted: number;
}
export interface ScanResult {
  status: ScanStatus;
  /** Plain-English reasons for a non-success status. Empty when succeeded. */
  problems: string[];
  /** True when the scan ran correctly and found nothing: reported as such, never as a failure or as success with results. */
  noOpportunitiesFound: boolean;
  counters: ScanCounters;
  candidates: DiscoveryCandidate[];
  release: string;
  startedAt: string;
  finishedAt: string;
}
