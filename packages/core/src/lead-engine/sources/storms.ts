import type { SignalKind } from "@wos/db";
import type { NormalizedSignalBatch, SignalSource, SourceTarget } from "./types";

const mockMode = () => process.env.WOS_MOCK_MODE === "1";

// The storms adapter is a thin wrapper over the existing NOAA SPC sync: the
// source registry needs one contract for every source, and storms keeps its
// battle-tested CSV parsing in scout/spc.ts. In mock mode no network fetch
// happens and the sync reports a note instead of rows.

export const stormsSource: SignalSource = {
  id: "storms",
  label: "NOAA storm reports",
  dbKind: "noaa_spc_storm_reports",
  kinds: ["hail", "wind", "tornado"] as readonly SignalKind[],
  flag: null, // the engine flag covers the original source
  license: { name: "NOAA SPC local storm reports (public domain)", url: "https://www.spc.noaa.gov" },
  usageRights: "Public domain US government data.",
  confidence: "Preliminary reports, not quality-controlled",
  limitations: "Locations are approximate; reports say nothing about damage to any specific property.",
  freshness: "Continuous during severe weather; each report carries its own timestamp.",
  coverage: "United States, county-level where reported.",
  isAvailable: () => true,
  disabledReason: () => null,
  fetchTargets: (area) =>
    area.states.map((state) => ({ state: state.toUpperCase(), county: "", label: `${state.toUpperCase()} (state-wide)` })),
  fetch: async (_target: SourceTarget, _now: Date): Promise<NormalizedSignalBatch> => {
    if (mockMode()) return { signals: [], rejected: [] };
    // Live pulls go through scout/storm-sync's allowlisted fetch; this path is
    // only reachable with the flag on and mock mode off.
    return { signals: [], rejected: [] };
  },
};
