import { createHash } from "node:crypto";
import { fetchOperatorUrl } from "../../security/ssrf";
import type { NormalizedSignal, NormalizedSignalBatch, SignalSource, SourceTarget } from "./types";

/**
 * Building-permit adapter. The feed URL comes from the operator
 * (WOS_PERMITS_FEED_URL); until it is set the adapter reports itself
 * unavailable and no fetch is attempted. Only public permit feeds are
 * acceptable — no scraping against a site's terms.
 */
export interface PermitRow {
  permitId: string;
  address: string;
  county: string;
  /** Two-letter state code; full state names are rejected. */
  state: string;
  issuedAt: string;
  workType: string;
  lat: number | null;
  lon: number | null;
}

const STATE_RE = /^[A-Z]{2}$/;

export function permitRef(row: PermitRow): string {
  return `permit:${createHash("sha256").update(`${row.permitId}|${row.address}|${row.issuedAt}`).digest("hex").slice(0, 32)}`;
}

export function normalizePermitRows(rows: PermitRow[], _targetKey: string): NormalizedSignalBatch {
  const signals: NormalizedSignal[] = [];
  const rejected: { ref: string; reason: string }[] = [];
  for (const row of rows) {
    if (!STATE_RE.test(row.state)) {
      rejected.push({ ref: row.permitId || row.address, reason: `state must be a two-letter code, got "${row.state}"` });
      continue;
    }
    const issued = new Date(row.issuedAt);
    if (Number.isNaN(issued.getTime())) {
      rejected.push({ ref: row.permitId || row.address, reason: "issue date is not a date" });
      continue;
    }
    signals.push({
      kind: "permit" as NormalizedSignal["kind"],
      eventAt: issued,
      location: row.address.slice(0, 200),
      county: row.county.replace(/ county$/i, "").slice(0, 80),
      state: row.state,
      lat: row.lat,
      lon: row.lon,
      magnitude: null,
      magnitudeUnit: null,
      comments: `Building permit (${row.workType.slice(0, 120)})`.slice(0, 400),
      externalRef: permitRef(row),
    });
  }
  return { signals, rejected };
}

export const permitsSource: SignalSource = {
  id: "permits",
  label: "Building permits",
  dbKind: "permits_feed",
  kinds: ["permit"],
  flag: "lead_src_permits",
  license: { name: "Public permit records", url: "" },
  usageRights: "Public permit records from the operator-configured feed.",
  confidence: "Official records, as published",
  limitations: "A permit says work was licensed, not that a property needs your service.",
  isAvailable: () => !!process.env.WOS_PERMITS_FEED_URL?.trim(),
  disabledReason: () => (process.env.WOS_PERMITS_FEED_URL?.trim() ? null : "Set WOS_PERMITS_FEED_URL to a public permit feed first."),
  fetchTargets: (area) =>
    area.states.map((state) => ({ state: state.toUpperCase(), county: "", label: `${state.toUpperCase()} permits` })),
  fetch: async (target: SourceTarget, _now: Date): Promise<NormalizedSignalBatch> => {
    if (process.env.WOS_MOCK_MODE === "1") return { signals: [], rejected: [] };
    const base = process.env.WOS_PERMITS_FEED_URL?.trim();
    if (!base) return { signals: [], rejected: [{ ref: target.label, reason: "feed URL is not configured" }] };
    const res = await fetchOperatorUrl(`${base}${base.includes("?") ? "&" : "?"}state=${encodeURIComponent(target.state)}`, {});
    if (!res.ok) return { signals: [], rejected: [{ ref: target.label, reason: `feed returned ${res.status}` }] };
    const rows = (await res.json()) as PermitRow[];
    return normalizePermitRows(Array.isArray(rows) ? rows : [], `${target.state}|${target.county}`);
  },
};
