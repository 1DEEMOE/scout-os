/**
 * Project Demand, Wave 1: shared contracts. Pure types and constants; no I/O.
 *
 * Lifecycle decision (replaces the 17-state proposal): a record has FIVE independent dimensions plus a sticky suppression flag.
 * "Actionable" is DERIVED (see verify.ts), never stored, so no combination of states can contradict it.
 */

/** A direct request; B verified commercial opportunity; C emerging demand; D strategic relationship; E aggregate market intelligence; F unverified candidate. */
export const DEMAND_TIERS = ["A", "B", "C", "D", "E", "F"] as const;
export type DemandTier = (typeof DEMAND_TIERS)[number];

/** What the evidence actually is. The tier is derived from this, never chosen freely. */
export const EVIDENCE_KINDS = [
  "quote_request", // an authorized first-party quote request or a voluntarily submitted Nodwright request
  "inbound_inquiry", // an authorized first-party inquiry (call, form, message)
  "procurement_notice", // an active public procurement notice (RFP, RFQ, bid)
  "public_service_request", // an ORGANIZATION's public request for a service from a permitted source
  "commercial_expansion", // documented expansion
  "new_business_record", // a newly formed organization in a licensed registry
  "construction_activity", // permit or construction record
  "environmental_event", // storm report or alert (area level)
  "contract_renewal_notice", // a documented renewal window
  "business_listing", // a business exists and matches the ideal customer profile
  "aggregate_statistic", // census/IRS-style aggregate
  "unverified_text", // anything else
] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

export type VerificationStatus = "unverified" | "pending" | "verified" | "rejected";
export type AvailabilityStatus = "open" | "expired" | "withdrawn" | "fulfilled" | "invalidated";
export type CompatibilityStatus = "unknown" | "compatible" | "incompatible";
/** Whether the OWNER may contact or participate. Granted only by an external authorization (source terms, consent, ledger); this module only records it. */
export type CommunicationStatus = "not_permitted" | "unknown" | "permitted";
export const ACQUISITION_STAGES = ["none", "reviewed", "accepted", "quoted", "booked", "completed"] as const;
export type AcquisitionStage = (typeof ACQUISITION_STAGES)[number];

export interface LifecycleState {
  verification: VerificationStatus;
  availability: AvailabilityStatus;
  compatibility: CompatibilityStatus;
  communication: CommunicationStatus;
  acquisition: AcquisitionStage;
  /** A decline is recorded separately from progress so it cannot be confused with a stage. */
  declined: boolean;
  /** Sticky. Nothing in this module clears it. */
  suppressed: boolean;
}

export interface GeoPoint { lat: number; lon: number }

/** An indexed opportunity. Mirrors proposed migration 0060. All timestamps are ISO strings (UTC). */
export interface DemandRecord {
  /** Stable opportunity identifier (deterministic from source + sourceRecordId). */
  id: string;
  tenantId: string;
  sourceId: string;
  sourceRecordId: string;
  sourcePolicyVersion: string;
  evidenceKind: EvidenceKind;
  /** Derived by classifyTier from evidenceKind and source; stored for filtering. */
  tier: DemandTier;
  /** Short title/summary of the permitted evidence (bounded). */
  title: string;
  /** Permitted evidence text (bounded; sources that forbid storage must not provide it). */
  evidenceExcerpt: string;
  evidenceUrl: string | null;
  requestedService: string;
  /** Organization that issued the request or is the subject of the record. Never a private individual from an external source. */
  organizationName: string | null;
  areaText: string | null;
  location: GeoPoint | null;
  publishedAt: string | null;
  retrievedAt: string;
  eventAt: string | null;
  expiresAt: string | null;
  /** 0-100, the source's own reliability, set by the source registry, not by AI. */
  sourceConfidence: number;
  /** Retention deadline from the source policy; the record is purged after this. */
  retainUntil: string;
  commercial: boolean;
  /** Mandatory requirements stated by the demand (licenses, certifications). */
  requiredQualifications: string[];
  /** Voluntarily stated budget, in cents. Null when absent; never estimated. */
  budgetCents: number | null;
  state: LifecycleState;
}

/** Plain-language owner description turned into a structured supply profile. */
export interface SupplyProfile {
  industry: string; // an id from the lexicon, or "custom"
  industryLabel: string;
  services: string[];
  serviceSynonyms: Record<string, string[]>;
  excludedServices: string[];
  customerCategories: Array<"consumer" | "commercial" | "fleet" | "property_manager" | "public_sector" | "referral_partner">;
  excludedCustomerCategories: string[];
  areaText: string | null;
  center: GeoPoint | null;
  radiusMiles: number | null;
  mobileService: boolean | null;
  emergencyService: boolean | null;
  /** Never inferred: stays empty unless the owner states them. */
  licenses: string[];
  minimumJobValueCents: number | null;
  /** Consequential inferences that a person must confirm before they drive a search. */
  needsConfirmation: string[];
  confirmedBy: string | null;
}

export type DemandBucket = "requesting_customer" | "active_commercial" | "emerging_demand" | "potential_customer" | "referral_partner";

export const MAX_RADIUS_MILES = 100;
export const SEARCH_BUDGET_CEILINGS = { maxSources: 6, maxRequests: 200, maxResults: 200, maxQueries: 12 } as const;
