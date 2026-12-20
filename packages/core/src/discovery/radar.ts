import { recommendNextAction, type NbaContext } from "./nba";
import type { SqlDb } from "./persist";

/** Research version = engine version + month, so a business can be re-researched once a month and each task is idempotent within its month. */
export const RESEARCH_ENGINE = "r2";
export const researchVersionFor = (d = new Date()) => `${RESEARCH_ENGINE}-${d.toISOString().slice(0, 7)}`;
export const RESEARCH_STALE_DAYS = 30;

/**
 * Live Opportunity Radar read model. Everything here is derived from stored rows: nothing is invented, animated or estimated.
 * Honesty rules: "relevance" states WHICH category matched, never a made-up score; "interest" is always "none established" for public listings;
 * contact state never exceeds "discovered"; scheduled monitoring is reported as off because no scheduler exists yet; a failed latest scan is shown as failed
 * while the last successful results stay visible and labelled with their date.
 */
export type RadarEmptyState = "storage_off" | "no_scan_yet" | "scan_failed_no_results" | "scan_ok_none_found" | "scan_running" | null;
export interface RadarScanLine { id: string; status: "running" | "succeeded" | "partial" | "failed"; startedAt: string; finishedAt: string | null; release: string | null; headline: string; detail: string; candidates: number; rowsRead: number; durationMs: number | null; conditions: string[] }
export type OwnerState = "new" | "saved" | "monitoring" | "dismissed";
export type ResearchState = "not_researched" | "queued" | "researching" | "completed" | "incomplete" | "failed" | "outdated" | "skipped_budget";
export interface ResearchView {
  state: ResearchState; text: string; lastResearchedAt: string | null; summary: string | null;
  facts: { text: string; source: string; kind: string; freshness: string; usable: boolean }[];
  documentedDemand: { text: string; source: string | null }[]; potential: string[]; unknowns: string[];
  contacts: { type: string; value: string; note: string }[]; cautions: string[]; nextStep: string | null; cost: string | null;
}
export interface RadarItem {
  id: string; name: string; place: string; category: string; categoryLabel: string; distanceMiles: number | null; isNew: boolean; ownerState: OwnerState;
  whyItMatters: string; relevance: string; interest: string;
  evidence: { source: string; release: string | null; license: string | null; likelihoodNote: string }[]; unknowns: string[];
  research: ResearchView; contact: { state: "none" | "discovered"; text: string; authorization: "not_authorized" | "authorized" | "suppressed"; authorizationText: string };
  recommendation: { label: string; why: string; blockedBy: string[] };
  nextActions: { action: "research_requested" | "saved" | "dismissed" | "monitoring"; label: string; why: string }[];
}
export interface RadarCoverage { name: string; status: "ready" | "needs_setup" | "off"; text: string; lastSuccessAt: string | null; release: string | null }
export interface RadarState {
  storage: "ready" | "not_enabled"; emptyState: RadarEmptyState; headline: string; strategy: Record<string, unknown> | null;
  lastScan: RadarScanLine | null; lastSuccess: RadarScanLine | null; showingResultsFrom: string | null;
  items: RadarItem[]; counts: { total: number; fresh: number; saved: number; monitoring: number; dismissed: number; /** businesses whose latest research finished and is not out of date (completed or incomplete) */ researched: number; byCategory: { label: string; count: number }[] };
  coverage: RadarCoverage[]; monitoring: { scheduled: false; text: string }; changes: string;
  /** Which slice of the ranked list `items` is: the list is ranked across ALL businesses (new first, then nearest, then name) and read a page at a time. */
  window: { offset: number; returned: number; matching: number; totalAccepted: number };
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

interface EntityRow { id: string; name: string; category: string | null; dedupe_key: string; existence_confidence: string | null; licenses: string[]; evidence: Record<string, unknown>; city: string | null; state: string | null; owner_kind: string | null; task_status: string | null; task_result: Record<string, unknown> | null; task_updated: Date | string | null; task_stale: boolean | null; task_note: string | null; prev_seen: boolean }
export interface Safeguards { suppressedEmails: ReadonlySet<string>; permittedEmails: ReadonlySet<string> }

const RESEARCH_TEXT: Record<ResearchState, string> = { not_researched: "Not researched yet.", queued: "Research is waiting to start.", researching: "Research is in progress.", completed: "Research is complete.", incomplete: "Research found only part of the picture. Read the cautions below.", failed: "Research did not finish. You can try again.", outdated: "This research is more than a month old. Refresh it before relying on it.", skipped_budget: "Research was skipped because this month's research limit was reached." };
const FLAG_TEXT: [RegExp, string][] = [[/^page_contains_instructions/, "One page tried to give instructions to an automated reader, so it was ignored."], [/^entity_unconfirmed/, "Some pages may not belong to this business."], [/^contradicting_evidence/, "The site suggests the business may have closed, moved or changed hands."], [/^hidden_text_removed/, "Hidden text on a page was ignored."], [/^model_summary_failed/, "The automatic summary was unavailable; only rule-based findings are shown."]];
const kindText = (c: unknown) => (c === "observed" ? "Seen on the page" : "The business's own claim");
type ResultShape = { status?: string; summary?: string; facts?: { quote: string; url: string; evidenceClass: string; freshness: string; usable: boolean; topic: string }[]; gap?: { documentedDemand?: { text: string; sourceUrl?: string }[]; potentialRelevance?: { text: string }[]; unknowns?: string[] }; contacts?: { type: string; value: string; note: string }[]; flags?: string[]; nextAction?: string; costUsd?: { measured?: number } };
function shapeResearch(e: EntityRow): ResearchView {
  const base = (state: ResearchState, extra: Partial<ResearchView> = {}): ResearchView => ({ state, text: RESEARCH_TEXT[state], lastResearchedAt: null, summary: null, facts: [], documentedDemand: [], potential: [], unknowns: [], contacts: [], cautions: [], nextStep: null, cost: null, ...extra });
  const st = e.task_status;
  if (st === "queued") return base("queued"); if (st === "running") return base("researching"); if (st === "failed") return base("failed", { text: e.task_note ? `Research did not finish: ${e.task_note.slice(0, 160)}` : RESEARCH_TEXT.failed });
  if (st === "skipped_budget") return base("skipped_budget"); if (st !== "done" || !e.task_result) return base("not_researched");
  const r = e.task_result as unknown as ResultShape; const at = e.task_updated ? new Date(e.task_updated).toISOString() : null;
  const cautions = (r.flags ?? []).map((f) => FLAG_TEXT.find(([re]) => re.test(f))?.[1]).filter((x): x is string => !!x);
  const state: ResearchState = e.task_stale ? "outdated" : r.status === "partial" ? "incomplete" : "completed";
  const seenQ = new Set<string>(); const facts = (r.facts ?? []).filter((f) => f.topic !== "title" && !seenQ.has(f.quote) && seenQ.add(f.quote)).slice(0, 6).map((f) => ({ text: String(f.quote).slice(0, 300), source: f.url, kind: kindText(f.evidenceClass), freshness: f.freshness === "stale" ? "Looks out of date" : f.freshness === "current" ? "Recent" : "Date not shown", usable: !!f.usable }));
  return base(state, { lastResearchedAt: at, summary: typeof r.summary === "string" ? r.summary.slice(0, 600) : null, facts, documentedDemand: (r.gap?.documentedDemand ?? []).slice(0, 3).map((d) => ({ text: d.text.slice(0, 400), source: d.sourceUrl ?? null })), potential: (r.gap?.potentialRelevance ?? []).slice(0, 4).map((p) => p.text.slice(0, 300)),
    unknowns: (r.gap?.unknowns ?? []).slice(0, 6), contacts: (r.contacts ?? []).slice(0, 4).map((c) => ({ type: c.type, value: c.value, note: c.note })), cautions, nextStep: typeof r.nextAction === "string" ? r.nextAction.slice(0, 300) : null,
    cost: typeof r.costUsd?.measured === "number" ? `Measured cost: $${r.costUsd.measured.toFixed(4)}` : null, text: state === "outdated" ? RESEARCH_TEXT.outdated : state === "incomplete" ? RESEARCH_TEXT.incomplete : RESEARCH_TEXT.completed });
}
function contactFor(hasListing: boolean, r: ResearchView, g: Safeguards): RadarItem["contact"] {
  const emails = r.contacts.filter((c) => c.type === "email").map((c) => c.value.toLowerCase()); const suppressed = emails.some((x) => g.suppressedEmails.has(x)); const permitted = !suppressed && emails.length > 0 && emails.every((x) => g.permittedEmails.has(x));
  const any = hasListing || r.contacts.length > 0;
  if (suppressed) return { state: "discovered", text: "Contact details were found, but one address is on your do-not-contact list.", authorization: "suppressed", authorizationText: "Do not contact." };
  if (permitted) return { state: "discovered", text: "An email address is on file with a recorded permission. Nothing has been sent from here.", authorization: "authorized", authorizationText: "A permission is recorded for the email address. Phone numbers are not checked here." };
  return any ? { state: "discovered", text: "A public phone number, email or website was found. Finding it is not permission to contact, and nothing has been sent.", authorization: "not_authorized", authorizationText: "Not authorized. No permission is recorded." } : { state: "none", text: "No public contact details found. Nothing has been sent.", authorization: "not_authorized", authorizationText: "Not authorized. No permission is recorded." };
}
function recommend(e: EntityRow, r: ResearchView, model: NbaContext["model"], g: Safeguards, owner: OwnerState): RadarItem["recommendation"] {
  const c = contactFor(false, r, g); const researchMap: Record<ResearchState, NbaContext["research"]> = { not_researched: "not_researched", queued: "queued", researching: "researching", completed: "completed", incomplete: "incomplete", failed: "failed", outdated: "outdated", skipped_budget: "not_researched" };
  const res = r.cautions.some((x) => /closed, moved/.test(x));
  const n = recommendNextAction({ model, category: "potential_commercial_account", documentedDemand: r.documentedDemand.length > 0, potentialRelevance: r.potential.length > 0, contradiction: res, research: researchMap[r.state], contactKnown: r.contacts.length > 0,
    communication: c.authorization === "authorized" ? "authorized" : "not_authorized", suppressed: c.authorization === "suppressed", owner: owner === "new" ? "none" : owner });
  void e; return { label: n.label, why: n.why, blockedBy: n.blockedBy };
}

export function shapeItem(e: EntityRow, release: string | null, categoryLabels: Map<string, string>, hasPrevious: boolean, guard: Safeguards = { suppressedEmails: new Set(), permittedEmails: new Set() }, model: NbaContext["model"] = "commercial_account"): RadarItem {
  const ev = (e.evidence ?? {}) as { evidence?: { matchedLabel?: string; datasets?: string[]; license?: string; sourceConfidence?: number | null }[]; distanceMiles?: number; whyThisMatters?: string; unknowns?: string[]; listingPhone?: string | null; website?: string | null };
  const first = ev.evidence?.[0]; const label = first?.matchedLabel ?? e.category ?? "business"; const catLabel = categoryLabels.get(label) ?? humanize(label);
  const conf = e.existence_confidence === null ? null : Number(e.existence_confidence);
  const ownerState: OwnerState = e.owner_kind === "dismissed" ? "dismissed" : e.owner_kind === "monitoring" ? "monitoring" : e.owner_kind === "saved" ? "saved" : "new";
  const research = shapeResearch(e);
  const rs = research.state;
  const hasPhone = !!ev.listingPhone || !!ev.website;
  const actions: RadarItem["nextActions"] = [];
  if (ownerState !== "dismissed") {
    if (rs === "not_researched" || rs === "failed" || rs === "outdated" || rs === "skipped_budget") actions.push({ action: "research_requested", label: "Research this business", why: "Find out what it does and whether it fits, with sources, before you decide." });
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
    research,
    contact: contactFor(hasPhone, research, guard), recommendation: recommend(e, research, model, guard, ownerState),
    nextActions: actions,
  };
}

export async function loadRadar(db: SqlDb, opts: { categoryLabels?: Map<string, string>; limit?: number; offset?: number; q?: string; include?: string; visibleOnly?: boolean } = {}): Promise<RadarState> {
  const base: RadarState = { storage: "ready", emptyState: null, headline: "", strategy: null, lastScan: null, lastSuccess: null, showingResultsFrom: null, items: [], counts: { total: 0, fresh: 0, saved: 0, monitoring: 0, dismissed: 0, researched: 0, byCategory: [] }, coverage: [], monitoring: { scheduled: false, text: "Scans run when you start them. Automatic scans are not switched on yet, so nothing is being watched between scans." }, changes: "" , window: { offset: 0, returned: 0, matching: 0, totalAccepted: 0 } };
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
    const limit = Math.max(1, Math.min(opts.limit ?? 200, 200)); const offset = Math.max(0, Math.floor(opts.offset ?? 0));
    const labels = opts.categoryLabels ?? labelMapFrom(out.strategy);
    const q = opts.q?.trim().slice(0, 80) || null;
    const like = q ? `%${q.replace(/[\\%_]/g, "\\$&")}%` : null;
    const matchedKeys = q ? [...labels].filter(([, plain]) => plain.toLowerCase().includes(q.toLowerCase())).map(([k]) => k) : [];
    const LABEL = "coalesce(e.evidence->'evidence'->0->>'matchedLabel', e.category, 'business')";
    const DIST = "CASE WHEN jsonb_typeof(e.evidence->'distanceMiles') = 'number' THEN (e.evidence->>'distanceMiles')::float8 END";
    const SEEN = "e.dedupe_key IN (SELECT q.dedupe_key FROM discovered_entities q WHERE q.scan_id = $2::uuid AND q.decision = 'accepted')";   // hashed once, not probed per row (dedupe_key is NOT NULL)
    // Step 1 (light): rank ALL businesses of the scan in SQL (new first, nearest, then name), apply the search, and take one page of ids.
    const ranked = (await db.query(
      `SELECT e.id, count(*) OVER ()::int AS matching FROM discovered_entities e LEFT JOIN prospects p ON p.tenant_id = e.tenant_id AND p.id = e.prospect_id
       WHERE e.scan_id = $1 AND e.decision = 'accepted'
         AND ($7::boolean IS NOT TRUE OR e.id NOT IN (SELECT l.entity_id FROM (SELECT DISTINCT ON (x.entity_id) x.entity_id, x.kind FROM discovery_outcome_events x WHERE x.kind IN ('saved','dismissed','monitoring') ORDER BY x.entity_id, x.occurred_at DESC, x.id DESC) l WHERE l.kind = 'dismissed'))
         AND ($5::text IS NULL OR e.name ILIKE $5 OR ${LABEL} ILIKE $5 OR p.city ILIKE $5 OR p.state ILIKE $5 OR ${LABEL} = ANY($6::text[]))
       ORDER BY ($2::uuid IS NOT NULL AND NOT ${SEEN}) DESC, coalesce(${DIST}, 1e9), e.name LIMIT $3 OFFSET $4`,
      [succ.id, prevSucc?.id ?? null, limit, offset, like, matchedKeys, opts.visibleOnly === true])).rows;
    const ids = [...new Set([...ranked.map((r) => String(r.id)), ...(opts.include && /^[0-9a-f-]{36}$/i.test(opts.include) ? [opts.include] : [])])];
    // Step 2: the detailed read, for exactly those ids.
    const rows = (await db.query(
      `SELECT e.id, e.name, e.category, e.dedupe_key, e.existence_confidence, e.licenses, e.evidence, p.city, p.state,
         (SELECT o.kind FROM discovery_outcome_events o WHERE o.tenant_id = e.tenant_id AND o.entity_id = e.id AND o.kind IN ('saved','dismissed','monitoring') ORDER BY o.occurred_at DESC, o.id DESC LIMIT 1) AS owner_kind,
         (SELECT t.status FROM discovery_research_tasks t WHERE t.tenant_id = e.tenant_id AND t.entity_id = e.id ORDER BY t.created_at DESC LIMIT 1) AS task_status,
         (SELECT t.result FROM discovery_research_tasks t WHERE t.tenant_id = e.tenant_id AND t.entity_id = e.id AND t.status = 'done' ORDER BY t.created_at DESC LIMIT 1) AS task_result,
         (SELECT t.updated_at FROM discovery_research_tasks t WHERE t.tenant_id = e.tenant_id AND t.entity_id = e.id AND t.status = 'done' ORDER BY t.created_at DESC LIMIT 1) AS task_updated,
         (SELECT t.updated_at < now() - make_interval(days => $3) FROM discovery_research_tasks t WHERE t.tenant_id = e.tenant_id AND t.entity_id = e.id AND t.status = 'done' ORDER BY t.created_at DESC LIMIT 1) AS task_stale,
         (SELECT t.failure_note FROM discovery_research_tasks t WHERE t.tenant_id = e.tenant_id AND t.entity_id = e.id ORDER BY t.created_at DESC LIMIT 1) AS task_note,
         ($2::uuid IS NOT NULL AND ${SEEN}) AS prev_seen
       FROM discovered_entities e LEFT JOIN prospects p ON p.tenant_id = e.tenant_id AND p.id = e.prospect_id
       WHERE e.scan_id = $1 AND e.decision = 'accepted' AND e.id = ANY($4::uuid[]) ORDER BY e.name`, [succ.id, prevSucc?.id ?? null, RESEARCH_STALE_DAYS, ids])).rows as unknown as EntityRow[];
    const emails = [...new Set(rows.flatMap((r) => ((r.task_result as { contacts?: { type: string; value: string }[] } | null)?.contacts ?? []).filter((c) => c.type === "email").map((c) => c.value.toLowerCase())))];
    const guard: Safeguards = emails.length === 0 ? { suppressedEmails: new Set(), permittedEmails: new Set() } : {
      suppressedEmails: new Set((await db.query("SELECT value FROM suppression_list WHERE channel = 'email' AND value = ANY($1::text[])", [emails])).rows.map((x) => String(x.value))),
      permittedEmails: new Set((await db.query("SELECT value FROM communication_permissions WHERE channel = 'email' AND revoked_at IS NULL AND value = ANY($1::text[])", [emails])).rows.map((x) => String(x.value))) };
    const modelName = typeof (out.strategy as { model?: unknown } | null)?.model === "string" ? String((out.strategy as { model: string }).model) : "commercial_account";
    const model: NbaContext["model"] = modelName === "contract" || modelName === "appointment_retention" ? modelName : "commercial_account";
    out.items = rows.map((r) => shapeItem(r, succ.dataset_release as string | null, labels, !!prevSucc, guard, model))
      .sort((a, b) => Number(b.isNew) - Number(a.isNew) || (a.distanceMiles ?? 1e9) - (b.distanceMiles ?? 1e9) || a.name.localeCompare(b.name));
    // Counts describe ALL businesses of the scan, not just this page: one aggregate in SQL.
    const agg = (await db.query(
      `SELECT ${LABEL} AS label, coalesce(o.kind, '') AS owner_kind, ($2::uuid IS NOT NULL AND NOT ${SEEN}) AS is_new,
         count(*)::int AS n
       FROM discovered_entities e
       LEFT JOIN LATERAL (SELECT x.kind FROM discovery_outcome_events x WHERE x.tenant_id = e.tenant_id AND x.entity_id = e.id AND x.kind IN ('saved','dismissed','monitoring') ORDER BY x.occurred_at DESC, x.id DESC LIMIT 1) o ON true
       WHERE e.scan_id = $1 AND e.decision = 'accepted' GROUP BY 1, 2, 3`, [succ.id, prevSucc?.id ?? null])).rows as { label: string; owner_kind: string; is_new: boolean; n: number }[];
    // Businesses whose latest research finished and is not out of date, not counting dismissed ones: one pass over the research tasks (same rule as shapeResearch).
    const researchedN = Number(((await db.query(
      `SELECT count(*)::int AS n FROM (SELECT DISTINCT ON (t.entity_id) t.status, t.updated_at FROM discovery_research_tasks t JOIN discovered_entities e ON e.id = t.entity_id AND e.tenant_id = t.tenant_id WHERE e.scan_id = $1 AND e.decision = 'accepted' AND e.id NOT IN (SELECT l.entity_id FROM (SELECT DISTINCT ON (x.entity_id) x.entity_id, x.kind FROM discovery_outcome_events x WHERE x.kind IN ('saved','dismissed','monitoring') ORDER BY x.entity_id, x.occurred_at DESC, x.id DESC) l WHERE l.kind = 'dismissed') ORDER BY t.entity_id, t.created_at DESC) l WHERE l.status = 'done' AND NOT (l.updated_at < now() - make_interval(days => $2))`, [succ.id, RESEARCH_STALE_DAYS])).rows[0] as { n: number } | undefined)?.n ?? 0);
    const by = new Map<string, number>(); const c = { total: 0, fresh: 0, saved: 0, monitoring: 0, dismissed: 0, researched: researchedN }; let everything = 0;
    for (const g of agg) {
      everything += g.n;
      if (g.owner_kind === "dismissed") { c.dismissed += g.n; continue; }
      c.total += g.n; if (g.is_new) c.fresh += g.n; if (g.owner_kind === "saved") c.saved += g.n; if (g.owner_kind === "monitoring") c.monitoring += g.n;
      const catLabel = labels.get(g.label) ?? humanize(g.label); by.set(catLabel, (by.get(catLabel) ?? 0) + g.n);
    }
    out.counts = { ...c, byCategory: [...by].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count) };
    out.window = { offset, returned: out.items.length, matching: Number(ranked[0]?.matching ?? 0), totalAccepted: everything };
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
