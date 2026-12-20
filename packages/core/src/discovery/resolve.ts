import { createHash } from "node:crypto";
import { distanceMiles } from "../intelligence/icp";
import type { DiscoveredPlace } from "./types";

const SUFFIX = /\b(inc|llc|l l c|ltd|co|corp|corporation|company|the)\b/g;
export const normName = (s: string): string =>
  s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/&/g, " and ").replace(SUFFIX, " ").replace(/[^a-z0-9]+/g, " ").trim();
export const phoneDigits = (s: string | null): string | null => { const d = (s ?? "").replace(/\D/g, ""); const t = d.length === 11 && d.startsWith("1") ? d.slice(1) : d; return t.length === 10 ? t : null; };

/** Stable key: normalized name + (phone, else postcode, else ~100 m grid cell). Never includes raw personal data beyond what the business listed. */
export function dedupeKey(p: DiscoveredPlace): string {
  const loc = phoneDigits(p.phone) ?? (p.postcode ? `z${p.postcode.slice(0, 5)}` : `g${p.lat.toFixed(3)},${p.lon.toFixed(3)}`);
  return "disc_" + createHash("sha256").update(`${normName(p.name)}|${loc}`).digest("hex").slice(0, 32);
}

/**
 * Collapses duplicate listings of one business. Two places are the same when the keys match, or when normalized names match and they are
 * within 0.1 mile. The record with the higher confidence (then more fields) is kept; the others are returned as `merged` for provenance.
 */
export function resolveDuplicates(places: readonly DiscoveredPlace[]): { kept: DiscoveredPlace[]; duplicates: number; mergedIds: Map<string, string[]> } {
  const score = (p: DiscoveredPlace) => (p.confidence ?? 0) * 10 + (p.phone ? 1 : 0) + (p.website ? 1 : 0) + (p.street ? 1 : 0);
  const sorted = [...places].sort((a, b) => score(b) - score(a) || a.sourceRecordId.localeCompare(b.sourceRecordId)); // deterministic
  const kept: DiscoveredPlace[] = [];
  const byKey = new Map<string, DiscoveredPlace>();
  const byName = new Map<string, DiscoveredPlace[]>();
  const mergedIds = new Map<string, string[]>();
  let duplicates = 0;
  for (const p of sorted) {
    const k = dedupeKey(p), n = normName(p.name);
    let into: DiscoveredPlace | undefined = byKey.get(k);
    if (!into) into = (byName.get(n) ?? []).find((q) => distanceMiles(q, p) <= 0.1);
    if (into) { duplicates++; const l = mergedIds.get(into.sourceRecordId) ?? []; l.push(p.sourceRecordId); mergedIds.set(into.sourceRecordId, l); continue; }
    kept.push(p); byKey.set(k, p); byName.set(n, [...(byName.get(n) ?? []), p]);
  }
  return { kept, duplicates, mergedIds };
}
