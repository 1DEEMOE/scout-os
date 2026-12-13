import { fetchOperatorUrl } from "../../security/ssrf";
import type { NormalizedSignal, NormalizedSignalBatch, SignalSource, SourceTarget } from "./types";

/**
 * County solar-fit model. Rows come from the operator-configured data file
 * (WOS_SOLAR_DATA_URL); until it is set the adapter stays disabled. Free and
 * public sources only.
 */
export interface SolarFitRow {
  county: string;
  state: string;
  /** Average global horizontal irradiance, kWh/m²/day. */
  avgGHI: number;
}

const STATE_RE = /^[A-Z]{2}$/;

export function normalizeSolarFit(rows: SolarFitRow[]): NormalizedSignalBatch {
  const signals: NormalizedSignal[] = [];
  const rejected: { ref: string; reason: string }[] = [];
  for (const row of rows) {
    if (!STATE_RE.test(row.state)) {
      rejected.push({ ref: `${row.county}, ${row.state}`, reason: `state must be a two-letter code, got "${row.state}"` });
      continue;
    }
    if (!(row.avgGHI >= 0 && row.avgGHI <= 10)) {
      rejected.push({ ref: `${row.county}, ${row.state}`, reason: "avgGHI must be 0–10" });
      continue;
    }
    signals.push({
      kind: "solar_fit" as NormalizedSignal["kind"],
      eventAt: new Date(),
      location: `${row.county} County, ${row.state}`,
      county: row.county.replace(/ county$/i, "").slice(0, 80),
      state: row.state,
      lat: null,
      lon: null,
      magnitude: null,
      magnitudeUnit: null,
      comments: `County average GHI ${row.avgGHI.toFixed(1)} kWh/m²/day`,
      externalRef: `solar:${row.state}:${row.county.replace(/ county$/i, "").toLowerCase().replace(/\s+/g, "-")}`,
    });
  }
  return { signals, rejected };
}

export const solarSource: SignalSource = {
  id: "solar",
  label: "Solar fit by county",
  dbKind: "solar_fit_model",
  kinds: ["solar_fit"],
  flag: "lead_src_solar",
  license: { name: "Public irradiance data", url: "" },
  usageRights: "Public irradiance data from the operator-configured source.",
  confidence: "County-level averages",
  limitations: "County averages say nothing about a specific roof, shade, or utility rate.",
  freshness: "County averages; refreshed when the configured dataset updates.",
  coverage: "Counties in the configured irradiance dataset.",
  isAvailable: () => !!process.env.WOS_SOLAR_DATA_URL?.trim(),
  disabledReason: () => (process.env.WOS_SOLAR_DATA_URL?.trim() ? null : "Set WOS_SOLAR_DATA_URL to a public irradiance dataset first."),
  fetchTargets: (area) =>
    area.states.map((state) => ({ state: state.toUpperCase(), county: "", label: `${state.toUpperCase()} solar fit` })),
  fetch: async (target: SourceTarget, _now: Date): Promise<NormalizedSignalBatch> => {
    if (process.env.WOS_MOCK_MODE === "1") return { signals: [], rejected: [] };
    const base = process.env.WOS_SOLAR_DATA_URL?.trim();
    if (!base) return { signals: [], rejected: [{ ref: target.label, reason: "data URL is not configured" }] };
    const res = await fetchOperatorUrl(`${base}${base.includes("?") ? "&" : "?"}state=${encodeURIComponent(target.state)}`, {});
    if (!res.ok) return { signals: [], rejected: [{ ref: target.label, reason: `dataset returned ${res.status}` }] };
    const rows = (await res.json()) as SolarFitRow[];
    return normalizeSolarFit(Array.isArray(rows) ? rows : []);
  },
};
