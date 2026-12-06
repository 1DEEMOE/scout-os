import type { SqlDb } from "./persist";

/**
 * Live Opportunity Radar read model. Everything here is derived from stored rows: nothing is invented, animated or estimated.
 * Honesty rules: "relevance" states WHICH category matched, never a made-up score; "interest" is always "none established" for public listings;
 * contact state never exceeds "discovered"; scheduled monitoring is reported as off because no scheduler exists yet; a failed latest scan is shown as failed
 * while the last successful results stay visible and labelled with their date.
 */
export type RadarEmptyState = "storage_off" | "no_scan_yet" | "scan_failed_no_results" | "scan_ok_none_found" | "scan_running" | null;
export interface RadarScanLine { id: string; status: "running" | "succeeded" | "partial" | "failed"; startedAt: string; finishedAt: string | null; release: string | null; headline: string; detail: string; candidates: number; rowsRead: number; durationMs: number | null; conditions: string[] }
export type OwnerState = "new" | "saved" | "monitoring" | "dismissed";
export type ResearchState = "not_started" | "queued" | "running" | "done" | "failed" | "skipped_budget";
export interface RadarItem {
  id: string; name: string; place: string; category: string; categoryLabel: string; distanceMiles: number | null; isNew: boolean; ownerState: OwnerState;
  whyItMatters: string; relevance: string; interest: string;
  evidence: { source: string; release: string | null; license: string | null; likelihoodNote: string }[]; unknowns: string[];
  research: { state: ResearchState; text: string }; contact: { state: "none" | "discovered"; text: string };
  nextActions: { action: "research_requested" | "saved" | "dismissed" | "monitoring"; label: string; why: string }[];
}
export interface RadarCoverage { name: string; status: "ready" | "needs_setup" | "off"; text: string; lastSuccessAt: string | null; release: string | null }
export interface RadarState {
  storage: "ready" | "not_enabled"; emptyState: RadarEmptyState; headline: string; strategy: Record<string, unknown> | null;
  lastScan: RadarScanLine | null; lastSuccess: RadarScanLine | null; showingResultsFrom: string | null;
  items: RadarItem[]; counts: { total: number; fresh: number; saved: number; monitoring: number; dismissed: number; byCategory: { label: string; count: number }[] };
  coverage: RadarCoverage[]; monitoring: { scheduled: false; text: string }; changes: string;
}

const PLAIN_COND: Record<string, string> = {
  invalid_taxonomy_mapping: "One of the business types we searched for is not a real category in the data source, so the search settings need a fix.",
  valid_category_no_local_businesses: "The business types are valid, but none were listed near you in this data release.",
  unverifiable_category: "We could not confirm that every business type we searched for exists in the data source.",
  source_outage: "The data source could not be reached.",
  empty_extract: "The data source returned nothing.",
  unsupported_schema: "The data source changed its format and this version cannot read it yet.",
};
const humanize = (s: string) => s.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

export function describeScan(s: { id: string; status: RadarScanLine["status"]; started_at: Date | string; finished_at: Date | string | null; dataset_release: string | null; candidates: number; rows_read: number; extract_ms: number | null; scan_ms: number | null; conditions: string[] }): RadarScanLine {
  const iso = (d: Date | string | null) => (d === null ? null : new Date(d).toISOString());
  const why = s.conditions.map((c) => PLAIN_COND[c]).filter(Boolean).join(" ");
  const headline = s.status === "running" ? "A scan is running" : s.status === "failed" ? "The last scan did not complete" : s.status === "partial" ? "The last scan finished with a warning"
    : s.candidates > 0 ? `Found ${s.candidates} ${s.candidates === 1 ? "business" : "businesses"} that match your plan` : "The scan finished and found no matching businesses";
  const dur = s.extract_ms === null && s.scan_ms === null ? null : (s.extract_ms ?? 0) + (s.scan_ms ?? 0);
  return { id: s.id, status: s.status, startedAt: iso(s.started_at)!, finishedAt: iso(s.finished_at), release: s.dataset_release, headline, detail: why, candidates: s.candidates, rowsRead: s.rows_read, durationMs: dur, conditions: s.conditions };
}

interface EntityRow { id: string; name: string; category: string | null; dedupe_key: string; existence_confidence: string | null; licenses: string[]; evidence: Record<string, unknown>; city: string | null; state: string | null; owner_kind: string | null; task_status: string | null; task_result: Record<string, unknown> | null; prev_seen: boolean }

export function shapeItem(e: EntityRow, release: string | null, categoryLabels: Map<string, string>, hasPrevious: boolean): RadarItem {
  const ev = (e.evidence ?? {}) as { evidence?: { matchedLabel?: string; datasets?: string[]; license?: string; sourceConfidence?: number | null }[]; distanceMiles?: number; whyThisMatters?: string; unknowns?: string[]; listingPhone?: string | null; website?: string | null };
  const first = ev.evidence?.[0]; const label = first?.matchedLabel ?? e.category ?? "business"; const catLabel = categoryLabels.get(label) ?? humanize(label);
  const conf = e.existence_confidence === null ? null : Number(e.existence_confidence);
  const ownerState: OwnerState = e.owner_kind === "dismissed" ? "dismissed" : e.owner_kind === "monitoring" ? "monitoring" : e.owner_kind === "saved" ? "saved" : "new";
  const rs = (e.task_status ?? "not_started") as ResearchState;
  const researchText: Record<ResearchState, string> = { not_started: "Not researched yet.", queued: "Research is waiting to start.", running: "Research is in progress.", done: "Research is complete.", failed: "Research did not finish. You can try again.", skipped_budget: "Research was skipped because this month's research limit was reached." };
  const hasPhone = !!ev.listingPhone || !!ev.website;
  const actions: RadarItem["nextActions"] = [];
  if (ownerState !== "dismissed") {
    if (rs === "not_started" || rs === "failed") actions.push({ action: "research_requested", label: "Research this business", why: "Find out what it does and whether it fits, with sources, before you decide." });
    if (ownerState === "new") actions.push({ action: "saved", label: "Save", why: "Keep it on your list." });
    if (ownerState !== "monitoring") actions.push({ action: "monitoring", label: "Watch it", why: "Tell us to flag changes to this business in later scans." });
    actions.push({ action: "dismissed", label: "Not relevant", why: "Hide it and skip it in future scans." });
  }
  return {
    id: e.id, name: e.name, place: [e.city, e.state].filter(Boolean).join(", ") || "Location in your service area", category: label, categoryLabel: catLabel, distanceMiles: typeof ev.distanceMiles === "number" ? ev.distanceMiles : null,
    isNew: hasPrevious && !e.prev_seen, ownerState, whyItMatters: `Listed as a business in the "${catLabel}" group${typeof ev.distanceMiles === "number" ? `, ${ev.distanceMiles} miles from the centre of your service area` : " in your service area"}. This shows the business exists; it does not show that it needs your service or wants to buy.`,
    relevance: `Matches the "${catLabel}" type in your plan. This is a match on business type, not a sign this business needs your service.`, interest: "No signs of interest. A public listing cannot show that a business wants to buy.",
    evidence: [{ source: "Overture Maps public places data", release, license: first?.license ?? e.licenses[0] ?? null, likelihoodNote: conf === null ? "The data source gives no estimate of whether this place still exists." : `The data source rates the chance this place exists at ${Math.round(conf * 100)}%. That is about the listing existing, not about fit.` }],
    unknowns: ev.unknowns?.length ? ev.unknowns : ["Whether they need your service", "Who makes the buying decision", "How many vehicles or locations they have"],
    research: { state: rs, text: rs === "done" && e.task_result && typeof (e.task_result as { summary?: unknown }).summary === "string" ? String((e.task_result as { summary: string }).summary).slice(0, 600) : researchText[rs] ?? researchText.not_started },
    contact: hasPhone ? { state: "discovered", text: "A public phone number or website was found. You are not authorized to contact them from here, and nothing has been sent." } : { state: "none", text: "No public contact details found. Nothing has been sent." },
    nextActions: actions,
  };
}

export async function loadRadar(db: SqlDb, opts: { categoryLabels?: Map<string, string>; limit?: number } = {}): Promise<RadarState> {
  const base: RadarState = { storage: "ready", emptyState: null, headline: "", strategy: null, lastScan: null, lastSuccess: null, showingResultsFrom: null, items: [], counts: { total: 0, fresh: 0, saved: 0, monitoring: 0, dismissed: 0, byCategory: [] }, coverage: [], monitoring: { scheduled: false, text: "Scans run when you start them. Automatic scans are not switched on yet, so nothing is being watched between scans." }, changes: "" };
  const has = (await db.query("SELECT to_regclass('public.discovery_scans') IS NOT NULL AS ok")).rows[0]?.ok === true;
  if (!has) return { ...base, storage: "not_enabled", emptyState: "storage_off", headline: "Discovery is not switched on for this workspace yet", coverage: coverageFor([], []) };
  const cols = "id, status, started_at, finished_at, dataset_release, candidates, rows_read, extract_ms, scan_ms, conditions, strategy_summary";
  const last = (await db.query(`SELECT ${cols} FROM discovery_scans ORDER BY started_at DESC LIMIT 1`)).rows[0];
  const succ = (await db.query(`SELECT ${cols} FROM discovery_scans WHERE status = 'succeeded' ORDER BY started_at DESC LIMIT 1`)).rows[0];
  const prevSucc = succ ? (await db.query("SELECT id FROM discovery_scans WHERE status = 'succeeded' AND started_at < $1 ORDER BY started_at DESC LIMIT 1", [succ.started_at])).rows[0] : undefined;
  const sources = (await db.query("SELECT s.kind, s.label, c.last_success_at, c.dataset_release FROM intelligence_sources s LEFT JOIN discovery_checkpoints c ON c.tenant_id = s.tenant_id AND c.source_id = s.id WHERE s.kind IN ('overture_places', 'sam_gov_opportunities')")).rows;
  const out: RadarState = { ...base, lastScan: last ? describeScan(last as never) : null, lastSuccess: succ ? describeScan(succ as never) : null, strategy: (last?.strategy_summary as Record<string, unknown> | undefined) ?? null, coverage: coverageFor(sources, []) };
  if (!last) return { ...out, emptyState: "no_scan_yet", headline: "No scan has been run yet" };
  if (succ) {
    const rows = (await db.query(
      `SELECT e.id, e.name, e.category, e.dedupe_key, e.existence_confidence, e.licenses, e.evidence, p.city, p.state,
         (SELECT o.kind FROM discovery_outcome_events o WHERE o.tenant_id = e.tenant_id AND o.entity_id = e.id AND o.kind IN ('saved','dismissed','monitoring') ORDER BY o.occurred_at DESC, o.id DESC LIMIT 1) AS owner_kind,
         (SELECT t.status FROM discovery_research_tasks t WHERE t.tenant_id = e.tenant_id AND t.entity_id = e.id ORDER BY t.created_at DESC LIMIT 1) AS task_status,
         (SELECT t.result FROM discovery_research_tasks t WHERE t.tenant_id = e.tenant_id AND t.entity_id = e.id AND t.status = 'done' ORDER BY t.created_at DESC LIMIT 1) AS task_result,
         ($2::uuid IS NOT NULL AND EXISTS (SELECT 1 FROM discovered_entities q WHERE q.scan_id = $2::uuid AND q.dedupe_key = e.dedupe_key AND q.decision = 'accepted')) AS prev_seen
       FROM discovered_entities e LEFT JOIN prospects p ON p.tenant_id = e.tenant_id AND p.id = e.prospect_id
       WHERE e.scan_id = $1 AND e.decision = 'accepted' ORDER BY e.name LIMIT $3`, [succ.id, prevSucc?.id ?? null, opts.limit ?? 200])).rows as unknown as EntityRow[];
    const labels = opts.categoryLabels ?? labelMapFrom(out.strategy);
    out.items = rows.map((r) => shapeItem(r, succ.dataset_release as string | null, labels, !!prevSucc))
      .sort((a, b) => Number(b.isNew) - Number(a.isNew) || (a.distanceMiles ?? 1e9) - (b.distanceMiles ?? 1e9) || a.name.localeCompare(b.name));
    const visible = out.items.filter((i) => i.ownerState !== "dismissed"); const by = new Map<string, number>();
    for (const i of visible) by.set(i.categoryLabel, (by.get(i.categoryLabel) ?? 0) + 1);
    out.counts = { total: visible.length, fresh: visible.filter((i) => i.isNew).length, saved: visible.filter((i) => i.ownerState === "saved").length, monitoring: visible.filter((i) => i.ownerState === "monitoring").length, dismissed: out.items.length - visible.length, byCategory: [...by].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count) };
    out.showingResultsFrom = out.lastSuccess!.finishedAt ?? out.lastSuccess!.startedAt;
    out.changes = !prevSucc ? "This is the first completed scan, so there is nothing to compare it with yet." : out.counts.fresh === 0 ? "Nothing new since the previous scan." : `${out.counts.fresh} new since the previous scan.`;
  }
  const stat = last.status as string;
  if (stat === "running") out.emptyState = out.items.length ? null : "scan_running";
  else if (stat === "failed") out.emptyState = out.items.length ? null : "scan_failed_no_results";
  else if (succ && out.counts.total === 0 && out.items.length === 0) out.emptyState = "scan_ok_none_found";
  out.headline = stat === "failed" ? (succ ? "The latest scan failed. Showing results from the last successful scan." : "The latest scan failed and there are no earlier results.") : stat === "running" ? "A scan is running" : out.lastScan!.headline;
  return out;
}

function coverageFor(sources: Record<string, unknown>[], _x: unknown[]): RadarCoverage[] {
  const places = sources.find((s) => s.kind === "overture_places"); const sam = sources.find((s) => s.kind === "sam_gov_opportunities");
  const when = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
  return [
    { name: "Business listings (Overture Maps)", status: places ? "ready" : "needs_setup", text: places ? (places.last_success_at ? "Connected. Updated monthly by the data provider." : "Connected, but no scan has finished yet.") : "Not connected yet.", lastSuccessAt: when(places?.last_success_at), release: (places?.dataset_release as string | undefined) ?? null },
    { name: "Government bid notices (SAM.gov)", status: sam ? "ready" : "off", text: sam ? "Connected." : "Off. It needs your own SAM.gov key and a check against a real response before it is switched on.", lastSuccessAt: when(sam?.last_success_at), release: null },
    { name: "Your own customers and inquiries", status: "off", text: "Not connected yet. This is how appointment businesses find people due to rebook.", lastSuccessAt: null, release: null },
  ];
}

/** Maps taxonomy labels back to the owner's plain category names, using the strategy summary stored with the scan. */
function labelMapFrom(summary: Record<string, unknown> | null): Map<string, string> {
  const m = new Map<string, string>(); const cats = summary?.categories;
  if (Array.isArray(cats)) for (const c of cats as { label?: unknown; labels?: unknown }[]) if (typeof c.label === "string" && Array.isArray(c.labels)) for (const l of c.labels) if (typeof l === "string") m.set(l, c.label);
  return m;
}
