/**
 * Evaluation metrics for an INDEPENDENT labeller (Wave 2B). Pure functions over (a) the system's ranked output and (b) labels supplied by someone other than the system's author.
 * Every proportion carries a Wilson 95% interval and its sample size: small samples must look small. Nothing here claims independence: independence is a property of who wrote
 * the labels, recorded in `labelledBy`, and `independenceClaim` refuses to say "independent" unless the labeller differs from the author and attested no access to the code.
 */
export interface Proportion { value: number | null; n: number; lo: number | null; hi: number | null }
export function wilson(successes: number, n: number, z = 1.96): Proportion {
  if (n === 0) return { value: null, n: 0, lo: null, hi: null };
  const p = successes / n; const d = 1 + (z * z) / n; const c = p + (z * z) / (2 * n); const m = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return { value: p, n, lo: Math.max(0, (c - m) / d), hi: Math.min(1, (c + m) / d) };
}
export interface Label { id: string; relevant: boolean; /** Labeller says an organization is actually requesting the service. */ directDemand: boolean; inRadius: boolean; /** Same underlying request as an earlier id: group key. */ duplicateGroup?: string | null }
export interface Returned { id: string; /** The system treated it as active direct demand (tier A or B in the active view). */ claimedDirect: boolean; claimedInRadius: boolean | null; evidenceComplete: boolean }

export interface IndependentReport {
  sample: { labelled: number; relevant: number; returned: number };
  precision: Proportion; recall: Proportion; precisionAt10: Proportion; precisionAt25: Proportion;
  directDemandAccuracy: Proportion; geographicAccuracy: Proportion; duplicateRate: Proportion; evidenceCompleteness: Proportion;
}
export function independentReport(labels: readonly Label[], ranked: readonly Returned[]): IndependentReport {
  const L = new Map(labels.map((l) => [l.id, l])); const known = ranked.filter((r) => L.has(r.id));
  const rel = (id: string) => L.get(id)?.relevant === true; const relevantTotal = labels.filter((l) => l.relevant).length;
  const tp = known.filter((r) => rel(r.id)).length;
  const at = (k: number) => { const top = known.slice(0, k); return wilson(top.filter((r) => rel(r.id)).length, top.length); };
  const geo = known.filter((r) => r.claimedInRadius !== null);
  const seen = new Set<string>(); let dups = 0;
  for (const r of known) { const g = L.get(r.id)!.duplicateGroup; if (!g) continue; if (seen.has(g)) dups++; else seen.add(g); }
  return {
    sample: { labelled: labels.length, relevant: relevantTotal, returned: known.length },
    precision: wilson(tp, known.length), recall: wilson(tp, relevantTotal), precisionAt10: at(10), precisionAt25: at(25),
    directDemandAccuracy: wilson(known.filter((r) => r.claimedDirect === L.get(r.id)!.directDemand).length, known.length),
    geographicAccuracy: wilson(geo.filter((r) => r.claimedInRadius === L.get(r.id)!.inRadius).length, geo.length),
    duplicateRate: wilson(dups, known.length), evidenceCompleteness: wilson(known.filter((r) => r.evidenceComplete).length, known.length),
  };
}
export interface LabelProvenance { labelledBy: string; authorOfSystem: string; hadAccessToCode: boolean; hadAccessToSetAOrBOrC: boolean; attestedAt: string | null }
export function independenceClaim(p: LabelProvenance): { independent: boolean; statement: string } {
  const independent = p.labelledBy.trim() !== "" && p.labelledBy.trim().toLowerCase() !== p.authorOfSystem.trim().toLowerCase() && !p.hadAccessToCode && !p.hadAccessToSetAOrBOrC && p.attestedAt !== null;
  return { independent, statement: independent ? `Labels written by ${p.labelledBy}, who attested no access to the system code or earlier sets.` : "NOT independent validation: the labeller is the author, unknown, had access to the code or earlier sets, or has not attested." };
}
