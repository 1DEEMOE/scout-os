/**
 * Live Opportunity Engine discovery core types. Pure data, no I/O.
 *
 * Central rule: a discovered business says "this business exists near you", never "this business wants to buy".
 * `intent` is the literal `null`, so no code path can attach intent to a discovery candidate.
 * Overture `confidence` is existence confidence only; it is stored as `sourceConfidence` and never feeds fit, intent or contact scores.
 */
export const OPPORTUNITY_TYPES = ["general_prospect", "potential_commercial_account", "partnership_candidate"] as const;
export type DiscoveryOpportunityType = (typeof OPPORTUNITY_TYPES)[number];

export type LicenseId = "CDLA-Permissive-2.0" | "Apache-2.0" | "CC0-1.0";
/** v2 = `basic_category` / `taxonomy` (current); legacy = removed `categories` field; none = no category information at all. */
export type CategorySchema = "taxonomy_v2" | "legacy_categories" | "none";

export interface DiscoveredPlace {
  sourceId: "overture_places";
  sourceRecordId: string;
  name: string;
  categorySchema: CategorySchema;
  basicCategory: string | null;
  taxonomyPrimary: string | null;
  taxonomyHierarchy: string[];
  taxonomyAlternates: string[];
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
  /** Overture existence confidence in [0,1]; null means the source has no estimate. */
  confidence: number | null;
  /** "open" | "permanently_closed" | "temporarily_closed", or null when the source does not say (unknown, not closed). */
  operatingStatus: string | null;
  datasets: string[];
  license: LicenseId;
  updateTime: string | null;
}

export type PlaceRejectReason = "not_an_object" | "missing_id" | "missing_name" | "bad_coordinates" | "license_unknown";
export type NormalizeResult = { ok: true; place: DiscoveredPlace } | { ok: false; reason: PlaceRejectReason; /** distinct dataset names seen, for diagnosing licence-table gaps */ datasets?: string[] };

export type MatchVia = "primary" | "hierarchy" | "alternate";
export interface Evidence {
  sourceId: "overture_places";
  sourceRecordId: string;
  release: string;
  license: LicenseId;
  datasets: string[];
  /** Existence confidence from the source. Not fit, not intent, not contact accuracy. */
  sourceConfidence: number | null;
  updateTime: string | null;
  matchedLabel: string;
  matchedVia: MatchVia;
}

export type ContactState = "discovered";
export interface DiscoveredContact { value: string; state: ContactState }

export interface DiscoveryCandidate {
  dedupeKey: string;
  kind: "organization";
  name: string;
  category: { basic: string | null; primary: string | null; hierarchy: string[] };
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

export type RejectReason = "closed" | "out_of_area" | "below_confidence" | "excluded_category" | "no_category_match" | "duplicate" | "previously_rejected" | "unlicensed" | "malformed";
export interface RejectedRecord { reason: RejectReason; sourceRecordId: string | null; name: string | null; detail: string | null }

export type ScanStatus = "succeeded" | "partial" | "failed";
/**
 * Distinct explanations a scan can carry. They are different things and must never be collapsed:
 *  invalid_taxonomy_mapping: a chosen label is not in the taxonomy (our mapping is wrong: a failure)
 *  valid_category_no_local_businesses: the label is real but nothing local carries it (a legitimate empty result)
 *  unverifiable_category: no official taxonomy supplied and the label is absent from the data, so we cannot tell which of the two it is
 *  source_outage: the source could not be read (not the same as an empty source)
 *  empty_extract: the source answered with zero rows
 *  unsupported_schema: rows are not in a schema this code supports
 */
export type ScanCondition = "invalid_taxonomy_mapping" | "valid_category_no_local_businesses" | "unverifiable_category" | "source_outage" | "empty_extract" | "unsupported_schema";
export interface ScanCounters {
  rowsRead: number; malformed: number; unlicensed: number; closed: number; outOfArea: number; noCategoryMatch: number;
  excluded: number; belowConfidence: number; duplicates: number; rememberedRejections: number; emitted: number;
  /** rows that carried category information in the schema the scan expects */
  rowsWithCategoryInfo: number; legacySchemaRows: number;
}
export interface SchemaDiagnostics {
  expected: "taxonomy_v2";
  rowsByCategorySchema: Record<CategorySchema, number>;
  distinctDatasets: Record<string, number>;
  unlicensedDatasets: Record<string, number>;
  /** Primary-category histogram of in-territory open places, whether or not they match the targets. Helps the owner choose real labels. */
  categoryHistogram: { label: string; count: number }[];
  targetLabelsNotFound: string[];
  taxonomyNotes: string[];
}
export interface ScanResult {
  status: ScanStatus;
  /** Plain-English reasons for a non-success status. Empty when succeeded. */
  problems: string[];
  warnings: string[];
  conditions: ScanCondition[];
  /** True when the scan ran correctly and found nothing: reported as such, never as a failure or as success with results. */
  noOpportunitiesFound: boolean;
  counters: ScanCounters;
  diagnostics: SchemaDiagnostics;
  candidates: DiscoveryCandidate[];
  /** Capped sample (see MAX_REJECTED_PER_REASON) of rejected records with the reason, for owner review. */
  rejected: RejectedRecord[];
  release: string;
  startedAt: string;
  finishedAt: string;
}
