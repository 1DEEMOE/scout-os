import type { StoredIntelligence } from "./intelligence-wiring";
import type { OutcomeRecord } from "./outcomes";

/**
 * The pilot's opportunity card: every field a business owner needs to decide whether to act, built ONLY from
 * what is stored (the opportunity's explanation and intelligence, the prospect row, recorded permissions and
 * the outcome ledger). Where the product holds no data it says so; nothing is inferred or invented.
 *
 * Invariant (enforced here, independent of the engine): an opportunity is never shown as "hot" unless a
 * person-recorded first-party buying signal exists for it (a quote request, inquiry or positive response).
 * Public evidence (storm reports, permits, models) and directory listings are never buying intent.
 */
export const FIRST_PARTY_INTENT_KINDS = ["quote_request", "inquiry", "positive_response"] as const;

export interface CardInput {
  opportunity: {
    id: string; vertical: string; stage: string; score: number; createdAt: Date | string; updatedAt: Date | string;
    explanation: unknown;
  };
  prospect: { name: string; email: string | null; phone: string | null; address: string | null; county: string | null; state: string | null; lat: number | string | null; lon: number | string | null; demo: boolean };
  permission: { basis: string; recordedAt: string } | null;
  suppressed: boolean;
  outcomes: Pick<OutcomeRecord, "kind" | "origin" | "amountCents" | "createdAt" | "note">[];
}

export interface LeadOpportunityCard {
  name: string;
  source: { kinds: string[]; sources: string[]; synthetic: boolean; provenance: string };
  discoveredAt: string;
  relevance: string[];
  verifiedBuyingIntent: { present: boolean; detail: string };
  geographicFit: string;
  contactability: { email: boolean; phone: boolean; address: boolean; note: string };
  confidence: { level: string; dataCompleteness: number | null; detail: string };
  status: { classification: string; shownAs: string; corrected: boolean };
  recommendedNextAction: string;
  contactPermission: string;
  outcomeHistory: string[];
}

type Evidence = { kind?: string; source?: string; demo?: boolean; place?: string; eventAt?: string; distanceMiles?: number | null };

export function opportunityCard(c: CardInput): LeadOpportunityCard {
  const ex = (c.opportunity.explanation ?? {}) as { evidence?: Evidence[]; whyRelevant?: string; whyIdentified?: string; intelligence?: StoredIntelligence };
  const ev = ex.evidence ?? [];
  const intel = ex.intelligence ?? null;
  const fp = c.outcomes.filter((o) => (FIRST_PARTY_INTENT_KINDS as readonly string[]).includes(o.kind));
  const classification = intel?.classification ?? "not evaluated";
  const hotWithoutIntent = classification === "hot" && fp.length === 0;
  const distances = ev.map((e) => e.distanceMiles).filter((d): d is number => typeof d === "number");
  const synthetic = c.prospect.demo || ev.some((e) => e.demo === true);
  return {
    name: c.prospect.name,
    source: {
      kinds: [...new Set(ev.map((e) => e.kind ?? "?"))],
      sources: [...new Set(ev.map((e) => e.source ?? "unknown source"))],
      synthetic,
      provenance: ev.length
        ? ev.map((e) => `${e.kind} — ${e.source ?? "unknown source"}${e.place ? `, ${e.place}` : ""}${e.eventAt ? `, ${e.eventAt.slice(0, 10)}` : ""}${e.demo ? " (DEMO/SYNTHETIC)" : ""}`).join("; ")
        : "No matched evidence stored",
    },
    discoveredAt: new Date(c.opportunity.createdAt).toISOString(),
    relevance: [ex.whyRelevant, ex.whyIdentified, ...(intel?.reasons ?? [])].filter((x): x is string => !!x),
    verifiedBuyingIntent: fp.length
      ? { present: true, detail: fp.map((o) => `${o.kind} recorded ${o.createdAt.slice(0, 10)} (${o.origin})${o.note ? `: ${o.note}` : ""}`).join("; ") }
      : { present: false, detail: "None recorded. Storm reports, permits and models are public evidence of a possible need, not buying intent." },
    geographicFit: distances.length
      ? `Nearest evidence ${Math.min(...distances).toFixed(1)} mi from the address on file`
      : c.prospect.county && c.prospect.state
        ? `Matched by county (${c.prospect.county}, ${c.prospect.state}); no coordinates to measure distance`
        : "Unknown: no location on file",
    contactability: {
      email: !!c.prospect.email,
      phone: !!c.prospect.phone,
      address: !!c.prospect.address,
      note: "Shows which contact fields are on file. Nothing here checks that an address or number works.",
    },
    confidence: intel
      ? { level: intel.confidence, dataCompleteness: intel.dataCoverage, detail: `Heuristic score ${c.opportunity.score}/100 from fixed rules; not a probability of closing.` }
      : { level: "unknown", dataCompleteness: null, detail: "Not evaluated by the Lead Engine yet." },
    status: hotWithoutIntent
      ? { classification, shownAs: "warm", corrected: true }
      : { classification, shownAs: classification, corrected: false },
    recommendedNextAction: c.suppressed
      ? "Do not contact: this person is on your suppression list."
      : intel?.nextAction ?? "Review the evidence before deciding.",
    contactPermission: c.suppressed
      ? "Suppressed (do not contact)"
      : c.permission
        ? `Recorded: ${c.permission.basis.replace(/_/g, " ")} (${c.permission.recordedAt.slice(0, 10)})`
        : "None recorded. The first touch needs a lawful basis you can show.",
    outcomeHistory: c.outcomes.length
      ? c.outcomes.map((o) => `${o.createdAt.slice(0, 10)} ${o.kind}${o.amountCents != null ? ` $${(o.amountCents / 100).toFixed(2)}` : ""} (${o.origin}, manual entry)`)
      : ["No outcomes recorded"],
  };
}
