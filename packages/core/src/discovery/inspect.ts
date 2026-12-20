import { normalizePlace } from "./places";
import { withinRadius } from "./plan";
import type { CategorySchema } from "./types";

export interface TerritoryInspection {
  rowsRead: number; usable: number; inTerritory: number; closedInTerritory: number; unknownStatusInTerritory: number;
  rowsByCategorySchema: Record<CategorySchema, number>; distinctDatasets: Record<string, number>; unlicensedDatasets: Record<string, number>;
  /** Primary labels present in the territory (open or unknown status), each with the hierarchy path of its first occurrence. */
  categories: { label: string; count: number; path: string[] }[];
}
const inc = (m: Record<string, number>, k: string) => { m[k] = (m[k] ?? 0) + 1; };

/** Describes what an extract actually contains inside a territory, so an owner picks REAL labels. No profile targets are needed or used. */
export function inspectExtract(rows: Iterable<unknown>, area: { center: { lat: number; lon: number }; radiusMiles: number }): TerritoryInspection {
  const out: TerritoryInspection = { rowsRead: 0, usable: 0, inTerritory: 0, closedInTerritory: 0, unknownStatusInTerritory: 0, rowsByCategorySchema: { taxonomy_v2: 0, legacy_categories: 0, none: 0 }, distinctDatasets: {}, unlicensedDatasets: {}, categories: [] };
  const cats = new Map<string, { count: number; path: string[] }>();
  for (const raw of rows) {
    out.rowsRead++;
    const n = normalizePlace(raw);
    if (!n.ok) { if (n.reason === "license_unknown") for (const d of n.datasets ?? ["(none)"]) inc(out.unlicensedDatasets, d); continue; }
    const p = n.place; out.usable++; out.rowsByCategorySchema[p.categorySchema]++; for (const d of p.datasets) inc(out.distinctDatasets, d);
    if (withinRadius(area, p) === null) continue;
    out.inTerritory++;
    if (p.operatingStatus === "permanently_closed" || p.operatingStatus === "temporarily_closed") { out.closedInTerritory++; continue; }
    if (p.operatingStatus === null) out.unknownStatusInTerritory++;
    const label = p.taxonomyPrimary ?? p.basicCategory; if (!label) continue;
    const e = cats.get(label); if (e) e.count++; else cats.set(label, { count: 1, path: p.taxonomyHierarchy });
  }
  out.categories = [...cats].map(([label, v]) => ({ label, ...v })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  return out;
}

/** Case-insensitive keyword search over observed labels and their hierarchy paths. Suggestion only; scans still use exact labels. */
export function searchCategories(ins: TerritoryInspection, keywords: readonly string[]): TerritoryInspection["categories"] {
  const ks = keywords.map((k) => k.trim().toLowerCase()).filter(Boolean);
  return ins.categories.filter((c) => ks.some((k) => c.label.includes(k) || c.path.some((p) => p.includes(k))));
}
