import type { DemandTier } from "./types";

/**
 * Source policy registry for Project Demand. Enforcement points: planner (source selection), index (ingest), matching (use), results (display).
 * NOTHING here is enabled for live use. Fixture sources exist only so synthetic proofs can run; they are refused in live mode.
 */
export type SourceKind = "first_party" | "public_procurement" | "public_registry" | "aggregate" | "environmental" | "fixture";
export type SourceStatus = "fixture_only" | "enabled" | "needs_owner_key" | "needs_policy_review" | "not_approved";

export interface SourcePolicy {
  id: string;
  label: string;
  kind: SourceKind;
  tiers: readonly DemandTier[];
  status: SourceStatus;
  policyVersion: string;
  /** 0-100; set here, never by AI. */
  confidence: number;
  allowsStorage: boolean;
  allowsExcerpt: boolean;
  allowsExport: boolean;
  /** True only when the source terms/consent allow the owner to contact the requester. */
  allowsContact: boolean;
  retentionDays: number;
  /** External sources never carry private individuals; first-party consent-based requests are the only exception. */
  mayContainIndividuals: boolean;
  /** Refresh cadence in hours (never advertise faster). */
  refreshHours: number | null;
  note: string;
}

const P = (s: Omit<SourcePolicy, "policyVersion">): SourcePolicy => ({ ...s, policyVersion: "2026-12-09.1" });

export const SOURCE_REGISTRY: readonly SourcePolicy[] = [
  P({ id: "fixture_first_party", label: "SYNTHETIC first-party requests", kind: "fixture", tiers: ["A"], status: "fixture_only", confidence: 90, allowsStorage: true, allowsExcerpt: true, allowsExport: false, allowsContact: true, retentionDays: 30, mayContainIndividuals: true, refreshHours: null, note: "Synthetic fixture. Stands in for the future consent-based request network." }),
  P({ id: "fixture_procurement", label: "SYNTHETIC procurement notices", kind: "fixture", tiers: ["B"], status: "fixture_only", confidence: 85, allowsStorage: true, allowsExcerpt: true, allowsExport: false, allowsContact: true, retentionDays: 90, mayContainIndividuals: false, refreshHours: null, note: "Synthetic fixture." }),
  P({ id: "fixture_public_requests", label: "SYNTHETIC organization service requests", kind: "fixture", tiers: ["A"], status: "fixture_only", confidence: 70, allowsStorage: true, allowsExcerpt: true, allowsExport: false, allowsContact: true, retentionDays: 60, mayContainIndividuals: false, refreshHours: null, note: "Synthetic fixture." }),
  P({ id: "fixture_registry", label: "SYNTHETIC business registry", kind: "fixture", tiers: ["C", "D"], status: "fixture_only", confidence: 75, allowsStorage: true, allowsExcerpt: true, allowsExport: false, allowsContact: false, retentionDays: 180, mayContainIndividuals: false, refreshHours: null, note: "Synthetic fixture." }),
  P({ id: "fixture_events", label: "SYNTHETIC events and aggregates", kind: "fixture", tiers: ["C", "E"], status: "fixture_only", confidence: 60, allowsStorage: true, allowsExcerpt: true, allowsExport: false, allowsContact: false, retentionDays: 365, mayContainIndividuals: false, refreshHours: null, note: "Synthetic fixture." }),
  P({ id: "sam_gov", label: "SAM.gov opportunities", kind: "public_procurement", tiers: ["B"], status: "needs_owner_key", confidence: 85, allowsStorage: true, allowsExcerpt: true, allowsExport: false, allowsContact: true, retentionDays: 90, mayContainIndividuals: false, refreshHours: 24, note: "Free key per account and daily request limits (doc 01). Owner signup required." }),
  P({ id: "overture_places", label: "Overture Maps places", kind: "public_registry", tiers: ["D"], status: "needs_policy_review", confidence: 60, allowsStorage: true, allowsExcerpt: false, allowsExport: false, allowsContact: false, retentionDays: 180, mayContainIndividuals: false, refreshHours: null, note: "Attribution and license review pending (D6)." }),
  P({ id: "fmcsa_census", label: "FMCSA Company Census", kind: "public_registry", tiers: ["D"], status: "needs_policy_review", confidence: 70, allowsStorage: true, allowsExcerpt: false, allowsExport: false, allowsContact: false, retentionDays: 180, mayContainIndividuals: false, refreshHours: 24, note: "Daily; license field unknown; never store person-name fields (doc 73)." }),
  P({ id: "nws_alerts", label: "NWS alerts", kind: "environmental", tiers: ["C"], status: "needs_policy_review", confidence: 70, allowsStorage: true, allowsExcerpt: true, allowsExport: false, allowsContact: false, retentionDays: 30, mayContainIndividuals: false, refreshHours: 1, note: "Area-level context only." }),
  P({ id: "ncei_storm_events", label: "NCEI Storm Events", kind: "environmental", tiers: ["C", "E"], status: "needs_policy_review", confidence: 65, allowsStorage: true, allowsExcerpt: true, allowsExport: false, allowsContact: false, retentionDays: 365, mayContainIndividuals: false, refreshHours: 24 * 30, note: "75-90 day publication lag." }),
  P({ id: "census_cbp", label: "Census County Business Patterns", kind: "aggregate", tiers: ["E"], status: "needs_owner_key", confidence: 80, allowsStorage: true, allowsExcerpt: true, allowsExport: false, allowsContact: false, retentionDays: 730, mayContainIndividuals: false, refreshHours: null, note: "Aggregate only; key and attribution notice required." }),
  // Business map listings (Google Maps place data) through Firecrawl Alexandria or the Apify Actor compass/crawler-google-places. Rights to store and show the
  // data in a multi-tenant product are not established (ip-flags #14). Owner decision 2026-12-26: gate both here until the terms are reviewed. Enabling = one status change.
  P({ id: "firecrawl_maps", label: "Business map listings via Firecrawl", kind: "public_registry", tiers: ["D"], status: "needs_policy_review", confidence: 55, allowsStorage: false, allowsExcerpt: false, allowsExport: false, allowsContact: false, retentionDays: 0, mayContainIndividuals: false, refreshHours: 168, note: "Identifies businesses only, never demand. Map-platform terms unreviewed." }),
  P({ id: "apify_google_places", label: "Business map listings via Apify", kind: "public_registry", tiers: ["D"], status: "needs_policy_review", confidence: 55, allowsStorage: false, allowsExcerpt: false, allowsExport: false, allowsContact: false, retentionDays: 0, mayContainIndividuals: false, refreshHours: 168, note: "Identifies businesses only, never demand. Map-platform and Actor terms unreviewed; paid add-ons that return personal data are never requested." }),
  P({ id: "nodwright_requests", label: "Nodwright customer request network", kind: "first_party", tiers: ["A"], status: "not_approved", confidence: 90, allowsStorage: true, allowsExcerpt: true, allowsExport: false, allowsContact: true, retentionDays: 90, mayContainIndividuals: true, refreshHours: null, note: "Needs consent, privacy and legal design (D12). No real requests accepted." }),
  P({ id: "public_forums", label: "Public community forums", kind: "public_registry", tiers: ["A"], status: "not_approved", confidence: 30, allowsStorage: false, allowsExcerpt: false, allowsExport: false, allowsContact: false, retentionDays: 0, mayContainIndividuals: true, refreshHours: null, note: "Platform terms and private-individual rules: unavailable." }),
  P({ id: "marketplace_apis", label: "Service marketplaces (Angi, Thumbtack, Bark)", kind: "public_registry", tiers: ["A"], status: "not_approved", confidence: 50, allowsStorage: false, allowsExcerpt: false, allowsExport: false, allowsContact: false, retentionDays: 0, mayContainIndividuals: true, refreshHours: null, note: "API access and terms not verified (D15)." }),
];

const BY_ID = new Map(SOURCE_REGISTRY.map((s) => [s.id, s]));
export const getSource = (id: string): SourcePolicy | undefined => BY_ID.get(id);

export type UseMode = "fixture" | "live";
export interface SourceUse { ok: boolean; reason: string | null }

/** Fixture sources run only in fixture mode; live mode needs status "enabled" (none today). Unknown ids are refused. */
export function checkSourceUse(id: string, mode: UseMode): SourceUse {
  const s = BY_ID.get(id);
  if (!s) return { ok: false, reason: `unknown source "${id}"` };
  if (mode === "fixture") return s.status === "fixture_only" ? { ok: true, reason: null } : { ok: false, reason: `${s.label} is not a fixture source` };
  if (s.status === "enabled") return { ok: true, reason: null };
  const why: Record<SourceStatus, string> = {
    fixture_only: "synthetic fixture: never used in live mode",
    enabled: "",
    needs_owner_key: "needs an owner-created key",
    needs_policy_review: "license and terms review pending",
    not_approved: "not approved for use",
  };
  return { ok: false, reason: `${s.label}: ${why[s.status]}` };
}
