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

// ---------- Socrata dialect ----------
//
// Most US open-data permit portals (data.cityofchicago.org,
// data.austintexas.gov, www.dallasopendata.com, …) run Socrata: a free,
// keyless JSON API at https://<host>/resource/<dataset-id>.json. Field names
// differ per dataset, so the adapter resolves them from
// WOS_PERMITS_SOCRATA_FIELDS (JSON map) first, then common aliases.

export interface SocrataFieldMap {
  permitId: string;
  address: string;
  issuedAt: string;
  workType: string;
  county?: string;
  state?: string;
  lat?: string;
  lon?: string;
}

const FIELD_ALIASES: Record<keyof SocrataFieldMap, readonly string[]> = {
  permitId: ["permit_number", "permit_num", "permitno", "permit_id", "record_id", "id"],
  address: ["address", "full_address", "street_address", "site_address", "address_full"],
  issuedAt: ["issue_date", "issued_date", "issuedate", "issued", "date_issued", "issue_dt"],
  workType: ["work_type", "work_description", "permit_type", "worktype", "description"],
  county: ["county"],
  state: ["state"],
  lat: ["latitude", "lat"],
  lon: ["longitude", "lon", "lng"],
};

export function isSocrataUrl(url: string): boolean {
  return /\/resource\/[a-z0-9_-]+\.json([?#]|$)/i.test(url);
}

type SocrataRow = Record<string, unknown> & { location?: { latitude?: unknown; longitude?: unknown } };

/** Resolve field names: env map wins, then aliases present in the row. */
export function resolveSocrataFields(sample: SocrataRow, envJson = process.env.WOS_PERMITS_SOCRATA_FIELDS): SocrataFieldMap | null {
  let env: Partial<SocrataFieldMap> = {};
  if (envJson?.trim()) {
    try {
      env = JSON.parse(envJson) as Partial<SocrataFieldMap>;
    } catch {
      return null; // a broken map fails loudly: the feed is reported unusable
    }
  }
  const keys = new Set(Object.keys(sample));
  const pick = (k: keyof SocrataFieldMap) => env[k] ?? FIELD_ALIASES[k].find((a) => keys.has(a));
  const required = { permitId: pick("permitId"), address: pick("address"), issuedAt: pick("issuedAt"), workType: pick("workType") };
  if (!required.permitId || !required.address || !required.issuedAt || !required.workType) return null;
  return { ...required, county: pick("county"), state: pick("state"), lat: pick("lat"), lon: pick("lon") } as SocrataFieldMap;
}

const sval = (row: SocrataRow, field: string | undefined) => (field ? row[field] : undefined);
const snum = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) ? n : null;
};

export function socrataRowsToPermits(rows: SocrataRow[], map: SocrataFieldMap, target: SourceTarget): PermitRow[] {
  return rows.map((r) => ({
    permitId: String(sval(r, map.permitId) ?? ""),
    address: String(sval(r, map.address) ?? ""),
    county: String(sval(r, map.county) ?? target.county ?? ""),
    state: String(sval(r, map.state) ?? target.state).toUpperCase(),
    issuedAt: String(sval(r, map.issuedAt) ?? ""),
    workType: String(sval(r, map.workType) ?? "permit"),
    lat: snum(sval(r, map.lat) ?? r.location?.latitude),
    lon: snum(sval(r, map.lon) ?? r.location?.longitude),
  }));
}

/** SoQL: recent rows only, biggest page Socrata allows without a token. */
export function socrataQueryUrl(base: string, issuedField: string, since: Date): string {
  const day = since.toISOString().slice(0, 10);
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}$where=${encodeURIComponent(`${issuedField} >= '${day}'`)}&$limit=5000`;
}

async function fetchSocrata(base: string, target: SourceTarget, now: Date): Promise<NormalizedSignalBatch> {
  const since = new Date(now.getTime() - 30 * 86_400_000);
  // Field map needs a sample row; probe with limit 1, then page the real query.
  const probe = await fetchOperatorUrl(`${base}${base.includes("?") ? "&" : "?"}$limit=1`, {});
  if (!probe.ok) return { signals: [], rejected: [{ ref: target.label, reason: `permit portal returned ${probe.status}` }] };
  const sample = ((await probe.json()) as SocrataRow[])[0];
  if (!sample) return { signals: [], rejected: [] }; // empty dataset is a quiet day
  const map = resolveSocrataFields(sample);
  if (!map) return { signals: [], rejected: [{ ref: target.label, reason: "cannot find permit id/address/issue-date/work-type fields; set WOS_PERMITS_SOCRATA_FIELDS" }] };
  const res = await fetchOperatorUrl(socrataQueryUrl(base, map.issuedAt, since), {});
  if (!res.ok) return { signals: [], rejected: [{ ref: target.label, reason: `permit portal returned ${res.status}` }] };
  const rows = (await res.json()) as SocrataRow[];
  return normalizePermitRows(socrataRowsToPermits(Array.isArray(rows) ? rows : [], map, target), `${target.state}|${target.county}`);
}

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
  freshness: "As published by the configured feed.",
  coverage: "Wherever the configured permit feed covers.",
  isAvailable: () => !!process.env.WOS_PERMITS_FEED_URL?.trim(),
  disabledReason: () =>
    process.env.WOS_PERMITS_FEED_URL?.trim()
      ? null
      : "Set WOS_PERMITS_FEED_URL to a public permit feed — a Socrata resource URL (https://<open-data-host>/resource/<dataset>.json) or a simple JSON feed.",
  fetchTargets: (area) =>
    area.states.map((state) => ({ state: state.toUpperCase(), county: "", label: `${state.toUpperCase()} permits` })),
  fetch: async (target: SourceTarget, now: Date): Promise<NormalizedSignalBatch> => {
    if (process.env.WOS_MOCK_MODE === "1") return { signals: [], rejected: [] };
    const base = process.env.WOS_PERMITS_FEED_URL?.trim();
    if (!base) return { signals: [], rejected: [{ ref: target.label, reason: "feed URL is not configured" }] };
    if (isSocrataUrl(base)) return fetchSocrata(base, target, now);
    const res = await fetchOperatorUrl(`${base}${base.includes("?") ? "&" : "?"}state=${encodeURIComponent(target.state)}`, {});
    if (!res.ok) return { signals: [], rejected: [{ ref: target.label, reason: `feed returned ${res.status}` }] };
    const rows = (await res.json()) as PermitRow[];
    return normalizePermitRows(Array.isArray(rows) ? rows : [], `${target.state}|${target.county}`);
  },
};
