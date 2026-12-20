import { industryAcquisition } from "./acquisition-matrix";
import { getIntel, liveBlockers, type Channel, type SourceIntel } from "./source-intel";

/**
 * Bounded source waterfall (Wave 2B). Given a confirmed industry and region it ranks sources by what they can PROVE: channel A/C direct demand first, then B, then D (synthetic).
 * It is deterministic, never executes anything, and states for every source whether it could run today. If no direct-demand source can run, the plan says so and offers strategic
 * prospects as a SEPARATE list; it never relabels them as demand and never substitutes a directory listing.
 */
export interface WaterfallStep { sourceId: string; label: string; channel: Channel; demandClass: SourceIntel["demandClass"]; role: "direct_demand" | "strategic_prospects" | "market_context" | "discovery_aid"; runnableToday: boolean; blockers: string[]; estUsd: number | null; estRequests: number }
export interface WaterfallPlan { industry: string; steps: WaterfallStep[]; directDemandAvailable: boolean; summary: string; strategicSeparate: WaterfallStep[]; budget: { maxSources: number; maxRequests: number; maxUsd: number }; withinBudget: boolean }
const ORDER: Record<Channel, number> = { C: 0, A: 1, B: 2, D: 3 };

export function planWaterfall(industryId: string, opts: { maxSources?: number; maxRequests?: number; maxUsd?: number; includeAids?: boolean } = {}): WaterfallPlan {
  const m = industryAcquisition(industryId); const maxSources = opts.maxSources ?? 4; const maxRequests = opts.maxRequests ?? 40; const maxUsd = opts.maxUsd ?? 0;
  const ids = [...new Set([...m.approvedSources, ...m.needsAgreement])];
  const all: WaterfallStep[] = ids.flatMap((id) => {
    const s = getIntel(id); if (!s) return [];
    const role: WaterfallStep["role"] = s.demandClass === "requesting" ? "direct_demand" : s.demandClass === "identifying" ? "strategic_prospects" : s.demandClass === "aggregate" ? "market_context" : "discovery_aid";
    const blockers = liveBlockers(id, "live"); const per = s.costUsd.per1kRequests === null ? null : s.costUsd.per1kRequests / 1000;
    return [{ sourceId: id, label: s.label, channel: s.channel, demandClass: s.demandClass, role, runnableToday: blockers.length === 0, blockers, estUsd: per === null ? null : +(per * 10).toFixed(4), estRequests: 10 }];
  });
  if (opts.includeAids) for (const id of ["exa_search_api", "brave_search_api"]) { const s = getIntel(id)!; all.push({ sourceId: id, label: s.label, channel: s.channel, demandClass: s.demandClass, role: "discovery_aid", runnableToday: false, blockers: liveBlockers(id, "live"), estUsd: (s.costUsd.per1kRequests ?? 0) / 100, estRequests: 10 }); }
  const rank = (a: WaterfallStep, b: WaterfallStep) => (a.role === "direct_demand" ? 0 : 1) - (b.role === "direct_demand" ? 0 : 1) || ORDER[a.channel] - ORDER[b.channel] || a.sourceId.localeCompare(b.sourceId);
  const sorted = [...all].sort(rank);
  const steps = sorted.filter((s) => s.role === "direct_demand" || s.role === "market_context").slice(0, maxSources);
  const strategicSeparate = sorted.filter((s) => s.role === "strategic_prospects");
  const directDemandAvailable = steps.some((s) => s.role === "direct_demand" && s.runnableToday);
  const reqs = steps.reduce((n, s) => n + s.estRequests, 0); const usd = steps.reduce((n, s) => n + (s.estUsd ?? 0), 0);
  const summary = directDemandAvailable ? "At least one direct-demand source can run today." : `No direct-demand source can run today for ${m.label}: ${steps.filter((s) => s.role === "direct_demand").map((s) => `${s.label} (${s.blockers[0] ?? "blocked"})`).join("; ") || "none exists without an agreement"}. Strategic prospects are listed separately and are not demand.`;
  return { industry: m.id, steps, directDemandAvailable, summary, strategicSeparate, budget: { maxSources, maxRequests, maxUsd }, withinBudget: reqs <= maxRequests && usd <= maxUsd };
}
