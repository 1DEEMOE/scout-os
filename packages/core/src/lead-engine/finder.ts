import type { Classification } from "./intelligence";
import type { StoredIntelligence, ContactStatus } from "./intelligence-wiring";

/**
 * Lead Finder query: filter, rank and paginate leads. Pure so it is unit-testable and shared by the page and API.
 * Ranking favours meaningful opportunities (classification, then priority, then intent), never raw ICP fit.
 * A lead with no intelligence block (created before the engine stored one) is shown as NEW and "not yet evaluated";
 * nothing is guessed for it.
 */
export interface FinderRow {
  id: string;
  stage: string;
  vertical: string;
  updatedAt: Date;
  intelligence: StoredIntelligence | null;
  prospect: { name: string; city: string | null; county: string | null; state: string | null };
}
export interface FinderQuery {
  classification?: Classification[];
  industry?: string;
  location?: string;
  minIcp?: number; minIntent?: number; minContactability?: number; minOpportunity?: number;
  /** Only leads whose strongest counted signal is at most this many days old. */
  freshDays?: number;
  source?: string;
  contactStatus?: ContactStatus;
  page?: number;
  pageSize?: number;
  now?: Date;
}
const RANK: Record<Classification, number> = { hot: 0, warm: 1, nurture: 2, new: 3, unqualified: 4 };
/** A person ruling a lead out always wins over the computed class. */
export const classificationOf = (r: FinderRow): Classification => (r.stage === "disqualified" ? "unqualified" : r.intelligence?.classification ?? "new");
const fin = (n: number | undefined, d: number) => (n === undefined || !Number.isFinite(n) ? d : n);

export function queryLeads(rows: FinderRow[], q: FinderQuery) {
  const now = q.now ?? new Date();
  const loc = typeof q.location === "string" ? q.location.trim().toLowerCase() : undefined;
  const src = typeof q.source === "string" ? q.source.trim().toLowerCase() : undefined;
  const filtered = rows.filter((r) => {
    const i = r.intelligence;
    if (q.classification?.length && !q.classification.includes(classificationOf(r))) return false;
    if (q.industry && r.vertical !== q.industry) return false;
    if (loc && ![r.prospect.city, r.prospect.county, r.prospect.state].some((x) => x?.toLowerCase().includes(loc))) return false;
    if (q.minIcp !== undefined && (i?.icpFit ?? -1) < q.minIcp) return false;
    if (q.minIntent !== undefined && (i?.intent ?? -1) < q.minIntent) return false;
    if (q.minContactability !== undefined && (i?.contactability ?? -1) < q.minContactability) return false;
    if (q.minOpportunity !== undefined && (i?.opportunity ?? -1) < q.minOpportunity) return false;
    if (q.freshDays !== undefined) {
      const newest = i?.contributions.reduce<number | null>((n, c) => (n === null ? +new Date(c.at) : Math.max(n, +new Date(c.at))), null) ?? null;
      if (newest === null || (now.getTime() - newest) / 86_400_000 > q.freshDays) return false;
    }
    if (src && !(i?.contributions ?? []).some((c) => c.source.toLowerCase().includes(src))) return false;
    if (q.contactStatus && i?.contactStatus !== q.contactStatus) return false;
    return true;
  });
  const sorted = [...filtered].sort((a, b) => {
    const ia = a.intelligence, ib = b.intelligence;
    return RANK[classificationOf(a)] - RANK[classificationOf(b)]
      || (ib?.priority ?? 0) - (ia?.priority ?? 0)
      || (ib?.intent ?? 0) - (ia?.intent ?? 0)
      || (ib?.opportunity ?? 0) - (ia?.opportunity ?? 0)
      || a.prospect.name.localeCompare(b.prospect.name)
      || (a.id < b.id ? -1 : 1);
  });
  const pageSize = Math.max(1, Math.min(Math.trunc(fin(q.pageSize, 25)), 100));
  const pages = Math.max(1, Math.ceil(sorted.length / pageSize));
  const page = Math.max(1, Math.min(Math.trunc(fin(q.page, 1)), pages));
  const counts: Record<Classification, number> = { hot: 0, warm: 0, nurture: 0, new: 0, unqualified: 0 };
  for (const r of rows) counts[classificationOf(r)]++;
  return { total: sorted.length, page, pages, pageSize, items: sorted.slice((page - 1) * pageSize, page * pageSize), counts };
}
