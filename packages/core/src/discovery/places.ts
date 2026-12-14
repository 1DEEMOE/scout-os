import type { CategorySchema, LicenseId, NormalizeResult } from "./types";

/**
 * Normalizes one Overture Maps Places record into a DiscoveredPlace. Untrusted input: strings are length-limited and stripped of
 * control characters, nothing is interpreted, nothing is invented.
 *
 * Verified against the official schema source (OvertureMaps/schema @ 4a2b2f0, 2026-12-03): `basic_category`, `taxonomy.{primary,hierarchy,alternates}`,
 * `operating_status` in {open, permanently_closed, temporarily_closed} or null, `confidence` in [0,1], `sources[].{property,dataset,license?,update_time?}`.
 * The docs guide spells the alternates field `alternate`; the schema source says `alternates`; both are accepted.
 * Accepts the flat shape DuckDB exports and the GeoJSON Feature shape (`properties` wrapper) used by the official examples.
 * The legacy `categories` field (removed as of the September 2026 release) is read only so it can be detected and reported.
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
const SNAKE = /^[a-z0-9_]{1,80}$/;
const snake = (v: unknown): string | null => { const t = cleanText(v, 80); return t && SNAKE.test(t) ? t : null; };

/** Overture provider -> licence, from the Places guide / attribution page (retrieved 2026-12-06). Keys are lowercase letters and digits only. */
export const PROVIDER_LICENSES: Readonly<Record<string, LicenseId>> = {
  meta: "CDLA-Permissive-2.0", microsoft: "CDLA-Permissive-2.0", pinmeto: "CDLA-Permissive-2.0", krick: "CDLA-Permissive-2.0",
  renderseo: "CDLA-Permissive-2.0", dac: "CDLA-Permissive-2.0", brightquery: "CDLA-Permissive-2.0", birdeye: "CDLA-Permissive-2.0",
  uberall: "CDLA-Permissive-2.0", opentravelalliance: "CDLA-Permissive-2.0", overture: "CDLA-Permissive-2.0",
  foursquare: "Apache-2.0", alltheplaces: "CC0-1.0",
};
// The exact dataset strings used inside real records have NOT been verified; unmatched ones are rejected as `license_unknown` and listed in diagnostics.
const PROVIDER_KEY = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const OK_SPDX: ReadonlySet<string> = new Set(["CDLA-Permissive-2.0", "Apache-2.0", "CC0-1.0"]);

function flatten(raw: Record<string, unknown>): Record<string, unknown> {
  const props = obj(raw.properties);
  if (raw.type === "Feature" && props) return { ...props, id: raw.id ?? props.id, geometry: raw.geometry ?? props.geometry };
  return raw;
}

function coordinates(r: Record<string, unknown>): { lat: number; lon: number } | null {
  let lat = num(r.lat), lon = num(r.lon ?? r.lng);
  if (lat === null || lon === null) {
    const g = obj(r.geometry);
    const c = g && g.type === "Point" ? arr(g.coordinates) : [];
    if (c.length >= 2) { lon = num(c[0]); lat = num(c[1]); }
  }
  if (lat === null || lon === null) { // a point's bounding box is the point
    const b = obj(r.bbox);
    if (b && num(b.xmin) !== null && b.xmin === b.xmax && b.ymin === b.ymax) { lon = num(b.xmin); lat = num(b.ymin); }
  }
  if (lat === null || lon === null) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  if (lat === 0 && lon === 0) return null; // the null island placeholder is not a location
  return { lat, lon };
}

function categories(r: Record<string, unknown>): { schema: CategorySchema; basic: string | null; primary: string | null; hierarchy: string[]; alternates: string[] } {
  const uniq = (xs: unknown[]) => { const o: string[] = []; for (const x of xs) { const s = snake(x); if (s && !o.includes(s)) o.push(s); } return o; };
  const tax = obj(r.taxonomy), legacy = obj(r.categories), basic = snake(r.basic_category);
  if (tax || basic) {
    const primary = tax ? snake(tax.primary) : null;
    const hierarchy = uniq(arr(tax?.hierarchy));
    if (primary && !hierarchy.includes(primary)) hierarchy.push(primary);
    return { schema: "taxonomy_v2", basic, primary, hierarchy, alternates: uniq([...arr(tax?.alternates), ...arr(tax?.alternate)]) };
  }
  if (legacy) { const primary = snake(legacy.primary); return { schema: "legacy_categories", basic: null, primary, hierarchy: primary ? [primary] : [], alternates: uniq([...arr(legacy.alternate), ...arr(legacy.alternates)]) }; }
  return { schema: "none", basic: null, primary: null, hierarchy: [], alternates: [] };
}

/** All sources must be permitted. An explicit SPDX id wins; otherwise the provider table decides. Unknown means unusable. */
function license(sources: unknown[]): { license: LicenseId | null; datasets: string[] } {
  const datasets: string[] = [];
  const found: LicenseId[] = [];
  let bad = sources.length === 0;
  for (const s of sources) {
    const o = obj(s); if (!o) { bad = true; continue; }
    const ds = cleanText(o.dataset, 60); if (ds && !datasets.includes(ds)) datasets.push(ds);
    const stated = typeof o.license === "string" ? o.license.trim() : null;
    if (stated) { if (OK_SPDX.has(stated)) found.push(stated as LicenseId); else bad = true; continue; } // includes share-alike or unrecognised licences
    const mapped = ds ? PROVIDER_LICENSES[PROVIDER_KEY(ds)] : undefined;
    if (mapped) found.push(mapped); else bad = true;
  }
  if (bad || found.length === 0) return { license: null, datasets };
  return { license: found.includes("Apache-2.0") ? "Apache-2.0" : found.includes("CDLA-Permissive-2.0") ? "CDLA-Permissive-2.0" : "CC0-1.0", datasets };
}

export function normalizePlace(input: unknown): NormalizeResult {
  const top = obj(input);
  if (!top) return { ok: false, reason: "not_an_object" };
  const r = flatten(top);
  const id = cleanText(r.id, 120);
  if (!id) return { ok: false, reason: "missing_id" };
  const names = obj(r.names);
  const name = cleanText(names?.primary ?? r.name, 200);
  if (!name) return { ok: false, reason: "missing_name" };
  const at = coordinates(r);
  if (!at) return { ok: false, reason: "bad_coordinates" };
  const sources = arr(r.sources);
  const lic = license(sources);
  if (!lic.license) return { ok: false, reason: "license_unknown", datasets: lic.datasets };

  const addr = obj(arr(r.addresses)[0]);
  const phone = cleanText(arr(r.phones)[0], 40);
  const website = cleanText(arr(r.websites)[0], 300);
  const c = categories(r);
  const updates = sources.map((s) => cleanText(obj(s)?.update_time, 40)).filter((x): x is string => x !== null).sort();
  const conf = num(r.confidence);
  const status = cleanText(r.operating_status, 40);
  return {
    ok: true,
    place: {
      sourceId: "overture_places", sourceRecordId: id, name, categorySchema: c.schema, basicCategory: c.basic, taxonomyPrimary: c.primary,
      taxonomyHierarchy: c.hierarchy, taxonomyAlternates: c.alternates, lat: at.lat, lon: at.lon,
      street: cleanText(addr?.freeform, 160), locality: cleanText(addr?.locality, 80), region: cleanText(addr?.region, 40),
      postcode: cleanText(addr?.postcode, 20), country: cleanText(addr?.country, 4),
      phone, website: website && /^https?:\/\//i.test(website) ? website : null,
      confidence: conf !== null && conf >= 0 && conf <= 1 ? conf : null,
      operatingStatus: status === "open" || status === "permanently_closed" || status === "temporarily_closed" ? status : null,
      datasets: lic.datasets, license: lic.license, updateTime: updates.length ? updates[updates.length - 1]! : null,
    },
  };
}
