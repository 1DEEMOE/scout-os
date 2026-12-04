/**
 * Lead temperature: a plain 1-10 rating and a hot / warm / cold band for any
 * industry. It is derived at read time from the stored heuristic score, its
 * breakdown and the pipeline stage, so it needs no new column and works for
 * every pack, including owner-built ones.
 *
 * It is a prioritisation aid, NOT a probability of closing. The rules are fixed
 * and every rating carries the reasons that produced it.
 */
export type Band = "hot" | "warm" | "cold";
export interface Factor { points: number; max: number; why: string }
export interface TemperatureInput {
  score: number; // 0-100 heuristic score
  breakdown: Record<string, unknown>;
  stage: "prospect" | "engaged" | "qualified" | "opportunity" | "disqualified" | string;
}
export interface Temperature {
  rating: number; // 1..10
  band: Band;
  label: string;
  reasons: string[];
  nextAction: string;
}

const STAGE_BONUS: Record<string, number> = { prospect: 0, engaged: 0.5, qualified: 1, opportunity: 1.5 };
const f = (b: Record<string, unknown>, k: string) => b[k] as Factor | undefined;

export function bandOf(rating: number): Band { return rating >= 8 ? "hot" : rating >= 5 ? "warm" : "cold"; }

export function leadTemperature(i: TemperatureInput): Temperature {
  const score = Math.max(0, Math.min(100, i.score));
  if (i.stage === "disqualified") {
    return { rating: 1, band: "cold", label: "Cold", reasons: ["Marked disqualified"], nextAction: "Leave it unless a new signal re-opens it." };
  }
  const reasons: string[] = [];
  let r = score / 10 + (STAGE_BONUS[i.stage] ?? 0);
  if (STAGE_BONUS[i.stage]) reasons.push(`Pipeline stage "${i.stage}" adds ${STAGE_BONUS[i.stage]}`);

  const engaged = (f(i.breakdown, "verifiedEngagement")?.points ?? 0) > 0;
  const fresh = f(i.breakdown, "freshness")?.points ?? 0;
  const freshMax = f(i.breakdown, "freshness")?.max ?? 20;
  const rel = f(i.breakdown, "signalRelevance");
  const geo = f(i.breakdown, "geographicFit");

  // A lead that has not been in touch and whose trigger is stale cannot be hot.
  if (!engaged && fresh < freshMax * 0.4 && r > 6) { r = 6; reasons.push("Capped at warm: no contact from them and the trigger is not recent"); }
  // Hot needs real evidence of timing or interest, not just a good fit.
  if (r >= 8 && !engaged && fresh < freshMax * 0.7 && !STAGE_BONUS[i.stage]) { r = 7; reasons.push("Capped below hot: good fit but nothing recent or from them yet"); }

  if (rel && rel.points >= rel.max * 0.7) reasons.push(`Strong trigger: ${rel.why}`);
  if (fresh >= freshMax * 0.7) reasons.push(f(i.breakdown, "freshness")!.why);
  if (geo && geo.points >= geo.max * 0.7) reasons.push(geo.why);
  if (engaged) reasons.push(f(i.breakdown, "verifiedEngagement")!.why);

  const rating = Math.max(1, Math.min(10, Math.round(r)));
  const band = bandOf(rating);
  const nextAction =
    band === "hot" ? "Reach out today, with your own approval where required, while the trigger is fresh."
    : band === "warm" ? "Queue a personal follow-up and confirm the details that would make it a fit."
    : "Keep listed. Watch for a new trigger, or nurture only with permission.";
  return { rating, band, label: band === "hot" ? "Hot" : band === "warm" ? "Warm" : "Cold", reasons, nextAction };
}
