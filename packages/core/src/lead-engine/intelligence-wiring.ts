import type { LeadPack } from "./packs";
import { evaluateLead, priorityRating, type IcpInput, type Intelligence, type IntentSignal, type SignalKind } from "./intelligence";

/**
 * Bridges the scan pipeline to the intelligence contract:
 *   Discovery -> Normalization (here) -> Entity (prospect) -> Signal collection -> Scoring -> Classification.
 * Pure: the scan passes in rows it already loaded, so reprocessing the same rows gives the same result,
 * and signals are keyed by their stored row id so the same observation can never count twice.
 */
const KIND_MAP: Record<string, SignalKind> = {
  hail: "storm_event", wind: "storm_event", tornado: "storm_event",
  permit: "permit",
  pest_pressure: "area_indicator", solar_fit: "area_indicator", broadband_gap: "area_indicator",
  reactivation: "past_customer",
};
export const intelligenceKindOf = (k: string): SignalKind => KIND_MAP[k] ?? "area_indicator";

export interface MatchedSignal {
  id: string; kind: string; eventAt: Date; demo: boolean; source: string;
  magnitude: number | null; magnitudeUnit: "in" | "mph" | null; description: string;
  distanceMiles: number | null;
}
export interface ProspectFacts {
  address: string | null; email: string | null; createdAt: Date;
  engaged: boolean; consentedEmail: boolean; suppressed: boolean;
}

export const INTELLIGENCE_VERSION = 1;
export type ContactStatus = "suppressed" | "consent_recorded" | "no_permission";
export type StoredIntelligence = Omit<Intelligence, "contactBlocked"> & {
  /** Permission state only. Nothing here verifies that an email address or phone number is valid. */
  contactStatus: ContactStatus;
  /** The fit facts used, so a later re-evaluation with no signals keeps them instead of forgetting the lead. */
  fitDims: IcpInput["dims"]; version: number; evaluatedAt: string; signalWindow: "matched" | "none_in_window" };

export function evaluateMatch(pack: LeadPack, p: ProspectFacts, matches: MatchedSignal[], radiusMiles: number, now: Date, priorDims?: IcpInput["dims"]): StoredIntelligence {
  const signals: IntentSignal[] = matches.map((m) => ({
    id: m.id,
    kind: intelligenceKindOf(m.kind),
    at: m.eventAt,
    source: m.source,
    verified: !m.demo, // an official feed record or the business's own records; demo rows are excluded downstream
    demo: m.demo,
    evidence: m.description,
  }));
  const best = matches
    .map((m) => pack.signalRelevance({ kind: m.kind as "hail", magnitude: m.magnitude, magnitudeUnit: m.magnitudeUnit }))
    .sort((a, b) => b.points / b.max - a.points / a.max)[0];
  const nearest = matches.reduce<number | null>((n, m) => (m.distanceMiles === null ? n : n === null ? m.distanceMiles : Math.min(n, m.distanceMiles)), null);
  const anyExact = nearest !== null;
  const icp: IcpInput = {
    dims: matches.length === 0 && priorDims ? priorDims : {
      // Industry, business type, size and value are not recorded for imported prospects, so they stay unknown rather than guessed.
      serviceRelevance: best ? best.points / best.max : null,
      geography: matches.length === 0 ? null : anyExact ? Math.max(0.5, 1 - 0.5 * (nearest! / Math.max(radiusMiles, 1))) : 0.5,
    },
  };
  const ageDays = Math.max(0, Math.floor((now.getTime() - p.createdAt.getTime()) / 86_400_000));
  const r = evaluateLead({
    icp,
    signals,
    contact: { hasAddress: !!p.address, consent: { email: p.consentedEmail }, priorEngagement: p.engaged, dataAgeDays: ageDays, blocked: p.suppressed },
    now,
  });
  const { contactBlocked: _drop, ...rest } = r;
  void _drop;
  return { ...rest, fitDims: icp.dims, contactStatus: p.suppressed ? "suppressed" : p.consentedEmail ? "consent_recorded" : "no_permission", version: INTELLIGENCE_VERSION, evaluatedAt: now.toISOString(), signalWindow: matches.length ? "matched" : "none_in_window" };
}

/**
 * Live overlay: a suppression added after the last scan must show immediately. Pure; does not write.
 * Contactability goes to 0, the opportunity score and priority are recomputed with the default weights,
 * and the next action says do not contact. Classification is left alone (suppression is independent of it).
 */
export function overlaySuppression(i: StoredIntelligence, blocked: boolean): StoredIntelligence {
  if (!blocked || i.suppression.blocked) return i;
  const w = { icp: 0.4, intent: 0.45, contactability: 0.15 };
  const opportunity = Math.round((((i.icpFit ?? 0) * w.icp + i.intent * w.intent) / (w.icp + w.intent + w.contactability)) * 10) / 10;
  return { ...i, contactability: 0, opportunity, priority: priorityRating(i.classification, opportunity), contactStatus: "suppressed", suppression: { blocked: true, reasons: ["on a suppression list"] }, nextAction: "Do not contact. Review the lead only if the suppression is lifted by the person.", warnings: [...i.warnings, "Do not contact: on a suppression list"] };
}

/** Applies the live suppression overlay to an opportunity's stored explanation JSON, leaving everything else untouched. */
export function withLiveSuppression<T>(explanation: T, blocked: boolean): T {
  const ex = explanation as unknown as { intelligence?: StoredIntelligence } | null;
  if (!blocked || !ex?.intelligence) return explanation;
  return { ...ex, intelligence: overlaySuppression(ex.intelligence, true) } as unknown as T;
}
