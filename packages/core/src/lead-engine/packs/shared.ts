import type { ScoreFactor } from "../../scout/verticals/types";
import type { LeadPack, PackSignal } from "./types";

/** Month names, January first, for seasonality copy. */
export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** Compliance defaults every shipped pack uses; custom packs inherit them. */
export const PACK_COMPLIANCE = {
  quietHours: { start: 21, end: 8 },
  licenseFields: [] as readonly string[],
};

/** Score factor helper: fixed points out of a fixed max, with a plain reason. */
export function tier(points: number, max: number, why: string): ScoreFactor {
  return { points, max, why };
}

/** Hail relevance tiers (max 30): size in inches. */
export function hailTier(magnitude: number | null): ScoreFactor {
  if (magnitude === null) return tier(8, 30, "Hail report, size not given");
  if (magnitude >= 1.75) return tier(30, 30, `Hail ${magnitude.toFixed(2)} in. (1.75 in. or larger)`);
  if (magnitude >= 1) return tier(20, 30, `Hail ${magnitude.toFixed(2)} in. (1 in. or larger)`);
  if (magnitude >= 0.75) return tier(14, 30, `Hail ${magnitude.toFixed(2)} in. (under 1 in.)`);
  return tier(10, 30, `Hail ${magnitude.toFixed(2)} in. (small)`);
}

/** Wind relevance tiers (max 30): speed in mph. */
export function windTier(magnitude: number | null): ScoreFactor {
  if (magnitude === null) return tier(6, 30, "Wind report, speed not measured (UNK)");
  if (magnitude >= 75) return tier(20, 30, `Wind ${magnitude} mph (75 mph or more)`);
  if (magnitude >= 58) return tier(12, 30, `Wind ${magnitude} mph (58 mph or more)`);
  return tier(6, 30, `Wind ${magnitude} mph (under 58 mph)`);
}

/** Tornado reports are always max relevance. */
export function tornadoTier(): ScoreFactor {
  return tier(30, 30, "Tornado report");
}

/**
 * Generic relevance for non-storm kinds (permits, seasonal pressure, model
 * rows): a mid-band score, because these are indicators, not emergencies.
 */
export function observedTier(kind: string): ScoreFactor {
  const why: Record<string, string> = {
    permit: "Building permit issued nearby",
    pest_pressure: "Seasonal pest pressure is elevated",
    solar_fit: "County scores well for solar fit",
    broadband_gap: "County has an underserved-broadband gap",
    reactivation: "Past customer due for re-contact",
    bid_notice: "A buyer posted a public solicitation nearby",
  };
  return tier(18, 30, why[kind] ?? `${kind} signal`);
}

export interface PackSeed {
  id: string;
  label: string;
  summary: string;
  signalKinds: readonly string[];
  relevance(s: PackSignal): ScoreFactor;
  describe(s: PackSignal): string;
  seasonMultipliers?: readonly number[];
  questions: readonly string[];
  stages: readonly string[];
  smsTemplate: string;
  whyRelevant: string;
  limitations: string;
  licenseFields?: readonly string[];
}

/** Assemble a pack with the shared compliance defaults. */
export function makePack(seed: PackSeed): LeadPack {
  return {
    id: seed.id,
    label: seed.label,
    summary: seed.summary,
    signalKinds: seed.signalKinds,
    signalRelevance: seed.relevance,
    describeSignal: seed.describe,
    seasonMultipliers: seed.seasonMultipliers ?? Array.from({ length: 12 }, () => 1),
    questions: seed.questions,
    stages: seed.stages,
    smsTemplate: seed.smsTemplate,
    whyRelevant: seed.whyRelevant,
    limitations: seed.limitations,
    compliance: { quietHours: { ...PACK_COMPLIANCE.quietHours }, licenseFields: seed.licenseFields ?? PACK_COMPLIANCE.licenseFields },
  };
}
