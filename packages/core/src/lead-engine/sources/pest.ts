import type { NormalizedSignalBatch, SignalSource } from "./types";

/**
 * Seasonal pest-pressure model. Pure calendar math computed in Nodwright —
 * no external data, no key. The pressure curve peaks in summer and bottoms in
 * winter, clamped to 0.5–1.5 so it composes with pack season multipliers.
 */

/** Pressure multiplier for a month (0 = January), clamped 0.5–1.5. */
export function pestPressureIndex(month: number): number {
  const curve = [0.6, 0.6, 0.9, 1.2, 1.4, 1.5, 1.5, 1.4, 1.2, 1, 0.8, 0.6];
  const m = ((month % 12) + 12) % 12;
  return Math.min(1.5, Math.max(0.5, curve[m]!));
}

export function pestPressureBatch(state: string, now: Date): NormalizedSignalBatch {
  const monthKey = now.toISOString().slice(0, 7); // YYYY-MM
  const idx = pestPressureIndex(now.getUTCMonth());
  return {
    signals: [
      {
        kind: "pest_pressure" as NormalizedSignalBatch["signals"][number]["kind"],
        eventAt: now,
        location: `${state} (state-wide)`,
        county: "", // state-wide rows carry an empty county
        state,
        lat: null,
        lon: null,
        magnitude: null,
        magnitudeUnit: null,
        comments: `Seasonal pest pressure index ${idx.toFixed(1)} for ${monthKey}`,
        externalRef: `pest:${monthKey}:${state}`,
      },
    ],
    rejected: [],
  };
}

export const pestSource: SignalSource = {
  id: "pest",
  label: "Pest season windows",
  dbKind: "pest_pressure_model",
  kinds: ["pest_pressure"],
  flag: "lead_src_pest",
  license: { name: "Computed in Nodwright; no external data.", url: "" },
  usageRights: "Computed in Nodwright; no external data.",
  confidence: "Seasonal model, regional only",
  limitations: "A regional seasonal model; it says nothing about any specific property.",
  freshness: "Seasonal windows, recomputed from the calendar.",
  coverage: "US regions covered by the seasonal model.",
  isAvailable: () => true,
  disabledReason: () => null,
  fetchTargets: (area) =>
    area.states.map((state) => ({ state: state.toUpperCase(), county: "", label: `${state.toUpperCase()} pest season` })),
  fetch: async (target, now) => pestPressureBatch(target.state, now),
};
