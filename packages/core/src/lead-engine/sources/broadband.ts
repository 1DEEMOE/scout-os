import { fetchOperatorUrl } from "../../security/ssrf";
import type { NormalizedSignal, NormalizedSignalBatch, SignalSource, SourceTarget } from "./types";

/**
 * County broadband-gap model. Rows come from the operator-configured data
 * file (WOS_BROADBAND_DATA_URL); until it is set the adapter stays disabled.
 */
export interface BroadbandRow {
  county: string;
  state: string;
  /** Share of locations without adequate broadband, 0–100. */
  underservedPct: number;
}

const STATE_RE = /^[A-Z]{2}$/;

export function normalizeBroadbandRows(rows: BroadbandRow[]): NormalizedSignalBatch {
  const signals: NormalizedSignal[] = [];
  const rejected: { ref: string; reason: string }[] = [];
  for (const row of rows) {
    if (!STATE_RE.test(row.state)) {
      rejected.push({ ref: `${row.county}, ${row.state}`, reason: `state must be a two-letter code, got "${row.state}"` });
      continue;
    }
    if (!(row.underservedPct >= 0 && row.underservedPct <= 100)) {
      rejected.push({ ref: `${row.county}, ${row.state}`, reason: "underservedPct must be 0–100" });
      continue;
    }
    signals.push({
      kind: "broadband_gap" as NormalizedSignal["kind"],
      eventAt: new Date(),
      location: `${row.county} County, ${row.state}`,
      county: row.county.replace(/ county$/i, "").slice(0, 80),
      state: row.state,
      lat: null,
      lon: null,
      magnitude: null,
      magnitudeUnit: null,
      comments: `${row.underservedPct.toFixed(0)}% of locations underserved`,
      externalRef: `broadband:${row.state}:${row.county.replace(/ county$/i, "").toLowerCase().replace(/\s+/g, "-")}`,
    });
  }
  return { signals, rejected };
}

export const broadbandSource: SignalSource = {
  id: "broadband",
  label: "Broadband gaps by county",
  dbKind: "broadband_gap_model",
  kinds: ["broadband_gap"],
  flag: "lead_src_broadband",
  license: { name: "Public broadband-availability data", url: "" },
  usageRights: "Public broadband-availability data from the operator-configured source.",
  confidence: "County-level estimates",
  limitations: "County estimates say nothing about service at any specific address.",
  freshness: "County estimates; refreshed when the configured dataset updates.",
  coverage: "Counties in the configured availability dataset.",
  isAvailable: () => !!process.env.WOS_BROADBAND_DATA_URL?.trim(),
  disabledReason: () => (process.env.WOS_BROADBAND_DATA_URL?.trim() ? null : "Set WOS_BROADBAND_DATA_URL to a public availability dataset first."),
  fetchTargets: (area) =>
    area.states.map((state) => ({ state: state.toUpperCase(), county: "", label: `${state.toUpperCase()} broadband gaps` })),
  fetch: async (target: SourceTarget, _now: Date): Promise<NormalizedSignalBatch> => {
    if (process.env.WOS_MOCK_MODE === "1") return { signals: [], rejected: [] };
    const base = process.env.WOS_BROADBAND_DATA_URL?.trim();
    if (!base) return { signals: [], rejected: [{ ref: target.label, reason: "data URL is not configured" }] };
    const res = await fetchOperatorUrl(`${base}${base.includes("?") ? "&" : "?"}state=${encodeURIComponent(target.state)}`, {});
    if (!res.ok) return { signals: [], rejected: [{ ref: target.label, reason: `dataset returned ${res.status}` }] };
    const rows = (await res.json()) as BroadbandRow[];
    return normalizeBroadbandRows(Array.isArray(rows) ? rows : []);
  },
};
