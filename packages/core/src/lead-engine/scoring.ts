import { freshness, geographicFit, type ScoreBreakdown } from "../scout/score";
import type { KindMultiplier } from "./feedback";
import type { LeadPack, PackSignal } from "./packs";

/**
 * Lead Engine scoring. Same five factors as the scout heuristic (ADR-004 §6),
 * but the pack — not a hard-coded vertical — supplies signal relevance, so any
 * industry scores against the same 100-point scale. Freshness and geographic
 * fit are reused from scout/score.ts unchanged; reliability and engagement use
 * the same tiers so a score means the same thing across packs.
 */
export interface EngineScoreInput {
  signal: PackSignal & { eventAt: Date };
  /** Miles between prospect and signal, or null when matched by county/state only. */
  distanceMiles: number | null;
  reliability: "crm_contact" | "import_with_coordinates" | "import_county_only";
  engaged: boolean;
  now: Date;
}

function reliability(r: EngineScoreInput["reliability"]) {
  if (r === "crm_contact") return { points: 15, max: 15, why: "Matches a contact already in your CRM" };
  if (r === "import_with_coordinates") return { points: 10, max: 15, why: "From your attested import, with coordinates" };
  return { points: 5, max: 15, why: "From your attested import, county only" };
}

export function scoreEngineMatch(
  pack: LeadPack,
  input: EngineScoreInput,
  opts?: { kindMultipliers?: Record<string, KindMultiplier> },
): { score: number; breakdown: ScoreBreakdown } {
  const base = pack.signalRelevance(input.signal);
  const km = opts?.kindMultipliers?.[input.signal.kind];
  const signalRelevance =
    km && km.m !== 1
      ? {
          points: Math.min(base.max, Math.round(base.points * km.m)),
          max: base.max,
          why: `${base.why} — adjusted ×${km.m.toFixed(2)} from your past results (${km.n} outcomes)`,
        }
      : base;
  const breakdown: ScoreBreakdown = {
    signalRelevance,
    freshness: freshness(input.signal.eventAt, input.now),
    geographicFit: geographicFit(input.distanceMiles),
    dataReliability: reliability(input.reliability),
    verifiedEngagement: input.engaged
      ? { points: 15, max: 15, why: "They've been in touch, or are an existing customer (recorded)" }
      : { points: 0, max: 15, why: "No recorded contact from them yet" },
  };
  const score = Object.values(breakdown).reduce((n, f) => n + f.points, 0);
  return { score, breakdown };
}
