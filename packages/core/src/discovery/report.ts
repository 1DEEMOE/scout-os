import { distanceMiles } from "../intelligence/icp";
import { normName } from "./resolve";
import type { DiscoveryPlan } from "./plan";
import type { DiscoveryCandidate, ScanResult } from "./types";

export const CONTACT_AUTH_STATUS = "NOT AUTHORIZED: a public listing is not consent; no outbound communication is permitted in this pilot";
export interface ReportRow {
  rank: number; name: string; category: string; location: string; distanceMiles: number; source: string; evidence: string; relevance: string;
  opportunityType: string; contactChannels: string; contactAuthorization: string; unknowns: string; recommendedNextAction: string;
}
export interface MeasuredGates {
  topN: number;
  /** measured from the emitted coordinates, recomputed here */ geographicRelevancePct: number | null;
  provenanceCompletenessPct: number | null; duplicatePairsInTopN: number; candidatesWithIntent: number;
  /** only the owner can measure this */ ownerRelevancePct: "PENDING OWNER REVIEW";
}
export interface ReviewReport { markdown: string; rows: ReportRow[]; measured: MeasuredGates }

const nextAction = (c: DiscoveryCandidate): string => {
  switch (c.opportunityType) {
    case "partnership_candidate": return "Owner review: keep or reject as a partner candidate. If kept, research the official website for a partnership fit before any contact decision.";
    case "potential_commercial_account": return "Owner review: keep or reject. If kept, research the business's official website for evidence that it operates the assets you service (Wave 2) before any contact decision.";
    default: return "Owner review: keep or reject. No contact decision until evidence of relevance exists.";
  }
};
const cell = (s: string) => s.replace(/\|/g, "/").replace(/\s+/g, " ");

/** Builds the owner-review package from a scan. Measures only what is measurable from the output; relevance is left to the owner. */
export function buildReviewReport(result: ScanResult, plan: DiscoveryPlan, opts: { title: string; topN?: number }): ReviewReport {
  const topN = opts.topN ?? 25;
  const top = result.candidates.slice(0, topN);
  const rows: ReportRow[] = top.map((c, i) => ({
    rank: i + 1, name: c.name, category: [c.category.primary, c.category.basic].filter(Boolean).join(" / ") || "(none)",
    location: [c.address.street, c.address.locality, c.address.region, c.address.postcode].filter(Boolean).join(", ") || `${c.lat.toFixed(4)}, ${c.lon.toFixed(4)}`,
    distanceMiles: c.distanceMiles,
    source: `Overture Places ${result.release}; record ${c.evidence[0]!.sourceRecordId}; datasets ${c.evidence[0]!.datasets.join("+") || "n/a"}; licence ${c.evidence[0]!.license}`,
    evidence: `listed in source; category "${c.evidence[0]!.matchedLabel}" matched by ${c.evidence[0]!.matchedVia}; source existence confidence ${c.evidence[0]!.sourceConfidence ?? "not stated"}; source updated ${c.evidence[0]!.updateTime ?? "n/a"}`,
    relevance: c.whyThisMatters, opportunityType: c.opportunityType,
    contactChannels: [c.phone ? `phone ${c.phone.value} (discovered, unverified)` : null, c.website ? `website ${c.website}` : null].filter(Boolean).join("; ") || "none listed",
    contactAuthorization: CONTACT_AUTH_STATUS, unknowns: c.unknowns.join("; "), recommendedNextAction: nextAction(c),
  }));
  const radius = plan.radiusMiles;
  let dupPairs = 0;
  for (let i = 0; i < top.length; i++) for (let j = i + 1; j < top.length; j++) if (top[i]!.dedupeKey === top[j]!.dedupeKey || (normName(top[i]!.name) === normName(top[j]!.name) && distanceMiles(top[i]!, top[j]!) <= 0.1)) dupPairs++;
  const measured: MeasuredGates = {
    topN: top.length,
    geographicRelevancePct: top.length ? Math.round((top.filter((c) => distanceMiles(plan.center, c) <= radius).length / top.length) * 1000) / 10 : null,
    provenanceCompletenessPct: top.length ? Math.round((top.filter((c) => c.evidence.length > 0 && c.evidence.every((e) => e.sourceRecordId && e.release && e.license && e.datasets.length >= 0)).length / top.length) * 1000) / 10 : null,
    duplicatePairsInTopN: dupPairs, candidatesWithIntent: result.candidates.filter((c) => c.intent !== null).length, ownerRelevancePct: "PENDING OWNER REVIEW",
  };
  const k = result.counters;
  const L: string[] = [];
  L.push(`# ${opts.title}`, "", `Scan status: **${result.status.toUpperCase()}**   Release: ${result.release}   Territory: ${plan.radiusMiles} mi around ${plan.center.lat}, ${plan.center.lon}   Model: ${plan.model}`, `Started ${result.startedAt}; finished ${result.finishedAt}.`, "");
  for (const p of result.problems) L.push(`- PROBLEM: ${p}`);
  for (const w of result.warnings) L.push(`- warning: ${w}`);
  if (result.problems.length || result.warnings.length) L.push("");
  if (result.status === "failed") { L.push("No opportunities are listed because the scan FAILED. This is not an empty result.", ""); }
  else {
    if (result.noOpportunitiesFound) L.push("The scan ran correctly and no business matched this profile in this extract. This is a result, not an error.", "");
    L.push(`## Top ${top.length} for owner review`, "", "Nothing here is a buying signal. These are businesses that exist near you and match the categories you chose. No outbound communication is authorized.", "");
    L.push("| # | Business | Category | Location | mi | Opportunity type | Contact channels | Contact authorization | Unknown | Next action |", "|---|---|---|---|---|---|---|---|---|---|");
    for (const r of rows) L.push(`| ${r.rank} | ${cell(r.name)} | ${cell(r.category)} | ${cell(r.location)} | ${r.distanceMiles} | ${r.opportunityType} | ${cell(r.contactChannels)} | NOT AUTHORIZED | ${cell(r.unknowns)} | ${cell(r.recommendedNextAction)} |`);
    L.push("", "Per-row source, evidence and relevance text is in `top25.csv`.", "");
  }
  L.push("## Measured (from this output only)", "", `- Geographic relevance of listed rows: ${measured.geographicRelevancePct ?? "n/a"}% (recomputed from coordinates; gate target 90%)`, `- Provenance completeness of listed rows: ${measured.provenanceCompletenessPct ?? "n/a"}%`, `- Duplicate pairs in listed rows: ${measured.duplicatePairsInTopN}`, `- Candidates carrying buying intent: ${measured.candidatesWithIntent}`, `- Owner-reviewed relevance (gate target 80%): ${measured.ownerRelevancePct}. Mark \`owner_relevant\` in top25.csv, then compute relevant / ${top.length}.`, "");
  L.push("## Funnel", "", `rows read ${k.rowsRead}; malformed ${k.malformed}; unlicensed ${k.unlicensed}; closed ${k.closed}; outside territory ${k.outOfArea}; below existence confidence ${k.belowConfidence}; excluded ${k.excluded}; category not targeted ${k.noCategoryMatch}; duplicates merged ${k.duplicates}; previously rejected ${k.rememberedRejections}; **candidates ${k.emitted}**.`, "");
  L.push("## Source coverage", "", `Datasets present: ${Object.entries(result.diagnostics.distinctDatasets).map(([d, n]) => `${d} (${n})`).join(", ") || "none"}.`, `Datasets dropped for unknown licence: ${Object.entries(result.diagnostics.unlicensedDatasets).map(([d, n]) => `${d} (${n})`).join(", ") || "none"}.`, `Category schema of rows: ${JSON.stringify(result.diagnostics.rowsByCategorySchema)}.`);
  if (result.diagnostics.taxonomyNotes.length) L.push(`Taxonomy notes: ${result.diagnostics.taxonomyNotes.join("; ")}.`);
  L.push("", "## Categories present in the territory (choose real labels from here)", "", result.diagnostics.categoryHistogram.slice(0, 60).map((h) => `${h.label} (${h.count})`).join(", ") || "none", "");
  L.push("## Rejected records (sample, capped per reason)", "", "| reason | record | name | detail |", "|---|---|---|---|");
  for (const r of result.rejected.slice(0, 120)) L.push(`| ${r.reason} | ${cell(r.sourceRecordId ?? "")} | ${cell(r.name ?? "")} | ${cell(r.detail ?? "")} |`);
  return { markdown: L.join("\n") + "\n", rows, measured };
}

const csvCell = (v: string | number) => { const s = String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
export function reviewCsv(rows: readonly ReportRow[]): string {
  const h = ["rank", "name", "category", "location", "distance_miles", "source", "evidence", "relevance_explanation", "opportunity_type", "contact_channels", "contact_authorization", "unknown", "recommended_next_action", "owner_relevant", "owner_note"];
  return [h.join(","), ...rows.map((r) => [r.rank, r.name, r.category, r.location, r.distanceMiles, r.source, r.evidence, r.relevance, r.opportunityType, r.contactChannels, r.contactAuthorization, r.unknowns, r.recommendedNextAction, "", ""].map(csvCell).join(","))].join("\n") + "\n";
}
