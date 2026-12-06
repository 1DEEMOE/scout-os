import type { LicenseId, NormalizeResult } from "./types";

/**
 * Normalizes one Overture Maps Places record (as exported to JSON by DuckDB) into a DiscoveredPlace.
 * Handles the current schema (`taxonomy`, `basic_category`, since the 2026-09 release) and the legacy `categories` field.
 * Untrusted input: strings are length-limited and stripped of control characters, nothing is interpreted, nothing is invented.
 */
// Intentional: this regex IS the sanitizer for control, zero-width and bidi-override characters in untrusted text.
// eslint-disable-next-line no-control-regex, no-irregular-whitespace
const CONTROL = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g;
export function cleanText(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const t = v.replace(CONTROL, " ").replace(/\s+/g, " ").trim();
  return t.length === 0 ? null : t.slice(0, max);
}
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const obj = (v: unknown): Record<string, unknown> | null => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

function coordinates(r: Record<string, unknown>): { lat: number; lon: number } | null {
  let lat = num(r.lat), lon = num(r.lon ?? r.lng);
  if (lat === null || lon === null) {
    const g = obj(r.geometry);
    const c = g && g.type === "Point" ? arr(g.coordinates) : [];
    if (c.length >= 2) { lon = num(c[0]); lat = num(c[1]); }
  }
  if (lat === null || lon === null) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  if (lat === 0 && lon === 0) return null; // the null island placeholder is not a location
  return { lat, lon };
}

function labels(r: Record<string, unknown>): { all: string[]; primary: string | null } {
  const out: string[] = [];
  const push = (s: unknown) => { const t = cleanText(s, 80); if (t && !out.includes(t)) out.push(t); };
  const tax = obj(r.taxonomy), legacy = obj(r.categories);
  let primary: string | null = null;
  if (tax) { primary = cleanText(tax.primary, 80); push(tax.primary); arr(tax.hierarchy).forEach(push); arr(tax.alternate).forEach(push); }
  if (legacy) { if (primary === null) primary = cleanText(legacy.primary, 80); push(legacy.primary); arr(legacy.alternate).forEach(push); }
  push(r.basic_category);
  return { all: out, primary };
}

/** Per-record licence: the source's own statement wins; otherwise derived from the dataset name. Unknown means unusable. */
function license(sources: unknown[]): { license: LicenseId | null; datasets: string[] } {
  const datasets: string[] = [];
  let anyFsq = false, anyStated: LicenseId | null = null, anyUnknown = false;
  for (const s of sources) {
    const o = obj(s); if (!o) continue;
    const ds = cleanText(o.dataset, 60); if (ds && !datasets.includes(ds)) datasets.push(ds);
    const lic = typeof o.license === "string" ? o.license : null;
    if (lic === "Apache-2.0") anyFsq = true;
    else if (lic === "CDLA-Permissive-2.0") anyStated = "CDLA-Permissive-2.0";
    else if (ds && /^foursquare$/i.test(ds)) anyFsq = true;
    else if (ds && /^(meta|microsoft|overture|pinmeto|uberall|krick|birdeye|dac|opentravel|renderseo|brightquery)$/i.test(ds)) anyStated = "CDLA-Permissive-2.0";
    else anyUnknown = true; // includes a stated licence we do not recognise, e.g. one with share-alike terms
  }
  if (sources.length === 0 || anyUnknown || (!anyFsq && !anyStated)) return { license: null, datasets };
  return { license: anyFsq ? "Apache-2.0" : "CDLA-Permissive-2.0", datasets };
}

export function normalizePlace(raw: unknown): NormalizeResult {
  const r = obj(raw);
  if (!r) return { ok: false, reason: "not_an_object" };
  const id = cleanText(r.id, 120);
  if (!id) return { ok: false, reason: "missing_id" };
  const names = obj(r.names);
  const name = cleanText(names?.primary ?? r.name, 200);
  if (!name) return { ok: false, reason: "missing_name" };
  const at = coordinates(r);
  if (!at) return { ok: false, reason: "bad_coordinates" };
  const lic = license(arr(r.sources));
  if (!lic.license) return { ok: false, reason: "license_unknown" };

  const addr = obj(arr(r.addresses)[0]);
  const phone = cleanText(arr(r.phones)[0], 40);
  const website = cleanText(arr(r.websites)[0], 300);
  const c = labels(r);
  const updates = arr(r.sources).map((s) => cleanText(obj(s)?.update_time, 40)).filter((x): x is string => x !== null).sort();
  return {
    ok: true,
    place: {
      sourceId: "overture_places", sourceRecordId: id, name, categoryLabels: c.all, categoryPrimary: c.primary,
      lat: at.lat, lon: at.lon,
      street: cleanText(addr?.freeform, 160), locality: cleanText(addr?.locality, 80), region: cleanText(addr?.region, 40),
      postcode: cleanText(addr?.postcode, 20), country: cleanText(addr?.country, 4),
      phone, website: website && /^https?:\/\//i.test(website) ? website : null,
      confidence: (() => { const x = num(r.confidence); return x !== null && x >= 0 && x <= 1 ? x : null; })(),
      operatingStatus: cleanText(r.operating_status, 40),
      datasets: lic.datasets, license: lic.license, updateTime: updates.length ? updates[updates.length - 1]! : null,
    },
  };
}
