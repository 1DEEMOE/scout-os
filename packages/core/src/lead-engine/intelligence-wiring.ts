import type { LeadPack } from "./packs";
import { evaluateLead, type IcpInput, type Intelligence, type IntentSignal, type SignalKind } from "./intelligence";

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
  contactStatus: ContactStatus; version: number; evaluatedAt: string; signalWindow: "matched" | "none_in_window" };

export function evaluateMatch(pack: LeadPack, p: ProspectFacts, matches: MatchedSignal[], radiusMiles: number, now: Date): StoredIntelligence {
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
    dims: {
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
  return { ...rest, contactStatus: p.suppressed ? "suppressed" : p.consentedEmail ? "consent_recorded" : "no_permission", version: INTELLIGENCE_VERSION, evaluatedAt: now.toISOString(), signalWindow: matches.length ? "matched" : "none_in_window" };
}
