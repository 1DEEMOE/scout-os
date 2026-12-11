import type { DiscoveredPlace, MatchVia } from "./types";

/**
 * Version-aware taxonomy registry. Labels are never guessed: a label is "known" only if the extract being scanned contains it (observed)
 * or the official taxonomy CSV for a stated release lists it. Owners choose exact labels; matching is exact, hierarchical or alternate,
 * never substring. A label that exists nowhere is reported, not silently treated as "no results".
 */
export interface TaxonomyRegistry {
  source: "observed" | "official_csv";
  /** Release the taxonomy file belongs to (the official explorer's taxonomy can lag the data release). Null for observed-only. */
  taxonomyRelease: string | null;
  labels: ReadonlySet<string>;
  /** Deprecated or renamed label -> current label. */
  redirects: ReadonlyMap<string, string>;
}
const SNAKE = /^[a-z0-9_]{1,80}$/;

export function observedRegistry(places: Iterable<DiscoveredPlace>): TaxonomyRegistry {
  const labels = new Set<string>();
  for (const p of places) {
    if (p.basicCategory) labels.add(p.basicCategory);
    if (p.taxonomyPrimary) labels.add(p.taxonomyPrimary);
    p.taxonomyHierarchy.forEach((l) => labels.add(l));
    p.taxonomyAlternates.forEach((l) => labels.add(l));
  }
  return { source: "observed", taxonomyRelease: null, labels, redirects: new Map() };
}

/**
 * Parses the official taxonomy CSV. The real file's header has NOT been seen by this implementation, so the parser accepts any header that
 * has a recognisable label column (`label`, `category`, `taxonomy`, `name`, `id`, `code`, `primary`) and optional hierarchy/path column, and
 * REFUSES anything else, so a format change fails loudly instead of yielding an empty taxonomy.
 */
export function parseTaxonomyCsv(text: string, taxonomyRelease: string | null): { ok: true; registry: TaxonomyRegistry } | { ok: false; error: string } {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim() !== "");
  if (lines.length < 2) return { ok: false, error: "taxonomy file has no data rows" };
  const split = (l: string) => { const o: string[] = []; let cur = "", q = false; for (let i = 0; i < l.length; i++) { const ch = l[i]!; if (ch === '"') { if (q && l[i + 1] === '"') { cur += '"'; i++; } else q = !q; } else if (ch === "," && !q) { o.push(cur); cur = ""; } else cur += ch; } o.push(cur); return o.map((x) => x.trim()); };
  const header = split(lines[0]!).map((h) => h.toLowerCase());
  const col = (names: string[]) => header.findIndex((h) => names.includes(h));
  const labelCol = col(["label", "category", "taxonomy", "name", "id", "code", "primary"]);
  const pathCol = col(["hierarchy", "path", "ancestors", "parents"]);
  const redirCol = col(["redirect", "replaced_by", "new_label"]);
  if (labelCol < 0) return { ok: false, error: `unrecognised taxonomy header (${header.slice(0, 8).join("|")}); expected a label/category/taxonomy column` };
  const labels = new Set<string>(); const redirects = new Map<string, string>();
  let valid = 0, total = 0;
  const add = (v: string | undefined): string | null => { const t = (v ?? "").trim().toLowerCase(); if (SNAKE.test(t)) { labels.add(t); return t; } return null; };
  for (const l of lines.slice(1)) {
    const cells = split(l); total++;
    const lab = add(cells[labelCol]); if (lab) valid++;
    if (pathCol >= 0 && cells[pathCol]) for (const part of cells[pathCol]!.split(/[>|/;]|,\s*/)) add(part.replace(/[[\]'"]/g, ""));
    if (lab && redirCol >= 0) { const to = (cells[redirCol] ?? "").trim().toLowerCase(); if (SNAKE.test(to) && to !== lab) redirects.set(lab, to); }
  }
  if (valid / total < 0.5) return { ok: false, error: `only ${valid} of ${total} taxonomy rows have a snake_case label; the file format is not what this parser expects` };
  return { ok: true, registry: { source: "official_csv", taxonomyRelease, labels, redirects } };
}

export const suggestLabels = (wanted: string, known: Iterable<string>, max = 5): string[] => {
  const parts = wanted.split("_").filter((p) => p.length >= 3);
  const scored: [string, number][] = [];
  for (const k of known) { let s = 0; if (k.includes(wanted) || wanted.includes(k)) s += 3; for (const p of parts) if (k.includes(p)) s += 1; if (s > 0) scored.push([k, s]); }
  return scored.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, max).map((x) => x[0]);
};

export interface TargetResolution {
  resolved: string[];
  unknown: { label: string; suggestions: string[] }[];
  redirected: { from: string; to: string }[];
  notes: string[];
}
/** Resolves owner-chosen exact labels against what is known. `known` should be the union of observed and (if supplied) official labels. */
export function resolveTargets(wanted: readonly string[], known: ReadonlySet<string>, official?: TaxonomyRegistry, dataRelease?: string): TargetResolution {
  const out: TargetResolution = { resolved: [], unknown: [], redirected: [], notes: [] };
  for (const w of wanted) {
    let label = w;
    const to = official?.redirects.get(w);
    if (to) { out.redirected.push({ from: w, to }); label = to; }
    if (known.has(label)) { if (!out.resolved.includes(label)) out.resolved.push(label); if (official && !official.labels.has(label)) out.notes.push(`"${label}" appears in the data but not in taxonomy ${official.taxonomyRelease ?? "file"}`); }
    else out.unknown.push({ label: w, suggestions: suggestLabels(w, known) });
  }
  if (official?.taxonomyRelease && dataRelease && official.taxonomyRelease !== dataRelease) out.notes.push(`taxonomy release ${official.taxonomyRelease} differs from data release ${dataRelease}`);
  return out;
}

export function matchPlace(p: DiscoveredPlace, targets: ReadonlySet<string>): { label: string; via: MatchVia } | null {
  if (p.taxonomyPrimary && targets.has(p.taxonomyPrimary)) return { label: p.taxonomyPrimary, via: "primary" };
  for (const l of p.taxonomyHierarchy) if (targets.has(l)) return { label: l, via: "hierarchy" };
  for (const l of p.taxonomyAlternates) if (targets.has(l)) return { label: l, via: "alternate" };
  if (p.basicCategory && targets.has(p.basicCategory)) return { label: p.basicCategory, via: "hierarchy" };
  return null;
}

export interface TargetClassification {
  /** labels to match against places (valid or observed) */ matchable: string[];
  observedInData: string[];
  /** in the official taxonomy but no place here carries them */ validNoLocal: string[];
  /** in neither the official taxonomy nor the data, with an official taxonomy supplied: our mapping is wrong */ invalid: { label: string; suggestions: string[] }[];
  /** absent from the data and no official taxonomy to say whether they are real */ unverifiable: { label: string; suggestions: string[] }[];
  redirected: { from: string; to: string }[];
  notes: string[];
}
/** Separates "wrong label" from "right label, no local businesses" from "cannot tell". Never guesses. */
export function classifyTargets(wanted: readonly string[], observed: ReadonlySet<string>, official?: TaxonomyRegistry, dataRelease?: string): TargetClassification {
  const out: TargetClassification = { matchable: [], observedInData: [], validNoLocal: [], invalid: [], unverifiable: [], redirected: [], notes: [] };
  const universe = new Set<string>(observed); official?.labels.forEach((l) => universe.add(l));
  for (const w of wanted) {
    let label = w; const to = official?.redirects.get(w);
    if (to) { out.redirected.push({ from: w, to }); label = to; }
    const inObs = observed.has(label), inOff = official ? official.labels.has(label) : false;
    if (inObs) { if (!out.observedInData.includes(label)) out.observedInData.push(label); if (!out.matchable.includes(label)) out.matchable.push(label); if (official && !inOff) out.notes.push(`"${label}" appears in the data but not in taxonomy ${official.taxonomyRelease ?? "file"}`); }
    else if (inOff) { if (!out.validNoLocal.includes(label)) out.validNoLocal.push(label); if (!out.matchable.includes(label)) out.matchable.push(label); }
    else if (official) out.invalid.push({ label: w, suggestions: suggestLabels(w, universe) });
    else out.unverifiable.push({ label: w, suggestions: suggestLabels(w, universe) });
  }
  if (official?.taxonomyRelease && dataRelease && official.taxonomyRelease !== dataRelease) out.notes.push(`taxonomy release ${official.taxonomyRelease} differs from data release ${dataRelease}`);
  return out;
}
