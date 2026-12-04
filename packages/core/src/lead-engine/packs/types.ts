import type { ScoreFactor } from "../../scout/verticals/types";

/**
 * A signal as packs see it. The kind is a plain string because packs cover the
 * eight engine kinds, while the live database enum still only names the three
 * storm kinds (proposed migration 0046 widens it).
 */
export interface PackSignal {
  kind: string;
  magnitude: number | null;
  magnitudeUnit: "in" | "mph" | null;
}

/**
 * A Lead Engine industry pack. Packs are declarative data: code paths outside
 * this directory stay generic, and owner-built custom packs hydrate into the
 * same shape (see ../custom-packs.ts).
 */
export interface LeadPack {
  id: string;
  label: string;
  summary: string;
  /** Signal kinds this pack reacts to (storm kinds plus the M2 adapter kinds). */
  signalKinds: readonly string[];
  /** Points for one signal, max 30. */
  signalRelevance(s: PackSignal): ScoreFactor;
  /** Plain description of a signal, never a damage claim. */
  describeSignal(s: PackSignal): string;
  /** 12 monthly multipliers (January first), each clamped to 0.5–1.5. */
  seasonMultipliers: readonly number[];
  /** Questions a person answers to qualify an engaged prospect (3–6). */
  questions: readonly string[];
  /** Pipeline stage names for this pack (3–8). */
  stages: readonly string[];
  /** First-touch SMS template (20–280 chars). STOP/HELP is enforced at the gate. */
  smsTemplate: string;
  /** Why signals matter for this trade (20–220 chars). Honest, never a damage claim. */
  whyRelevant: string;
  /** What the data cannot say. Always shown next to scores. */
  limitations: string;
  compliance: {
    /** SMS quiet hours, recipient local: start (inclusive) to end (exclusive). */
    quietHours: { start: number; end: number };
    /** Extra fields a jurisdiction may require (e.g. license numbers). */
    licenseFields: readonly string[];
  };
}
