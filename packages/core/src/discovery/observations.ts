import { MIN_SAMPLE, type Group } from "./outcomes";

/**
 * Strategy observations: plain statements about the groups of businesses in THIS workspace, each with its numerator, denominator and caveats.
 * They never change a setting, scoring rule, suppression rule or communication rule, and nothing is shared across workspaces.
 * A group is mentioned only when it has at least MIN_SAMPLE businesses AND at least MIN_OUTCOMES outcomes behind the comparison, and the gap is large enough to be worth a look.
 * This is not a significance test; the owner decides whether anything is worth acting on.
 */
export const MIN_OUTCOMES = 5;
export const MIN_GAP = 2;   // a group must be at least twice, or at most half, the overall rate to be mentioned
export interface Observation { id: string; dimension: "category" | "industry" | "source"; group: string; metric: "responded" | "customers"; groupCount: number; groupOf: number; overallCount: number; overallOf: number; direction: "higher" | "lower"; statement: string; caveats: string[]; reviewHint: string; changesNothing: true }
const CAVEATS = [
  "Groups were reached with different strategies, so a gap may reflect how they were approached rather than the group itself.",
  "Only businesses you chose to approach could respond. This is a selected sample, not a random one.",
  "Outcomes you have not recorded yet are missing, which can make a group look worse than it is.",
  "No confidence interval or significance test is computed. Treat it as a reason to look, not a finding.",
];
const pct = (n: number, d: number) => `${Math.round((n / d) * 100)}%`;
type Dim = Observation["dimension"]; type Metric = Observation["metric"];
const NAME: Record<Metric, string> = { responded: "replied or responded", customers: "became customers" };

export function observe(groups: { byCategory: Group[]; byIndustry: Group[]; bySource: Group[] }): Observation[] {
  const out: Observation[] = [];
  const dims: [Dim, Group[]][] = [["category", groups.byCategory], ["industry", groups.byIndustry], ["source", groups.bySource]];
  for (const [dim, gs] of dims) {
    for (const metric of ["responded", "customers"] as Metric[]) {
      const tot = gs.reduce((a, g) => ({ n: a.n + g[metric].n, of: a.of + g[metric].of }), { n: 0, of: 0 });
      if (tot.of < MIN_SAMPLE || tot.n < MIN_OUTCOMES) continue;   // too little overall to compare against
      const overall = tot.n / tot.of;
      for (const g of gs) {
        const r = g[metric]; if (r.rate === null || r.of < MIN_SAMPLE) continue;   // group below the reporting floor
        const higher = r.rate >= overall * MIN_GAP && r.n >= MIN_OUTCOMES; const lower = overall > 0 && r.rate <= overall / MIN_GAP && tot.n - r.n >= MIN_OUTCOMES;
        if (!higher && !lower) continue;
        const direction = higher ? "higher" : "lower";
        out.push({
          id: `${dim}:${g.label}:${metric}`, dimension: dim, group: g.label, metric, groupCount: r.n, groupOf: r.of, overallCount: tot.n, overallOf: tot.of, direction,
          statement: `${r.n} of ${r.of} businesses in "${g.label}" (${pct(r.n, r.of)}) ${NAME[metric]}, against ${tot.n} of ${tot.of} (${pct(tot.n, tot.of)}) across all ${dim === "source" ? "sources" : dim === "industry" ? "industries" : "categories"}. That is ${direction} than the overall rate.`,
          caveats: CAVEATS,
          reviewHint: higher ? `You could review whether "${g.label}" deserves more of your attention. Nothing was changed.` : `You could review whether "${g.label}" is worth the effort it is getting. Nothing was changed.`,
          changesNothing: true,
        });
      }
    }
  }
  return out.sort((a, b) => b.groupOf - a.groupOf).slice(0, 8);
}
