import { createHash } from "node:crypto";
import { formatCents } from "../format-money";
import { loadBudget } from "./budget";
import type { SqlDb } from "./persist";
import { researchVersionFor } from "./radar";
import { enqueueResearch } from "./research-enqueue";

/**
 * Continuous discovery: durable schedules, fenced runs, change detection, source health, and the daily summary.
 * A schedule only says WHEN a run is due. A run needs a connected scan source; with none, it is recorded as skipped with that reason. Hosted activation is OFF: nothing here starts by itself.
 */
export const HOSTED_ACTIVATION = false;
export type Frequency = "daily" | "weekly" | "monthly";
export const LEASE_MINUTES = 10; export const MAX_ATTEMPTS_PER_SLOT = 3; export const AUTO_PAUSE_AFTER = 3;

/** What we can honestly detect today, and what we cannot (and why). Nothing outside the first list is ever reported as a change. */
export const DETECTABLE_CHANGES = ["new_business", "operating_status_changed", "new_evidence", "evidence_changed"] as const;
export const UNAVAILABLE_CHANGES: { label: string; why: string }[] = [
  { label: "Publicly documented business openings or expansions", why: "No source that reports them is connected." },
  { label: "New or changed procurement opportunities and deadlines", why: "Procurement data needs an authorised SAM.gov key, which is not connected." },
  { label: "Customer rebooking windows", why: "Needs your own customer records imported with permission to contact." },
  { label: "Verified first-party inquiries", why: "Needs an inbound channel that is not connected." },
  { label: "Changes in permission to contact", why: "Not reported here; the contact-rules ledger stays the only source." },
];

export function nextRun(freq: Frequency, from: Date): Date {
  const d = new Date(from.getTime());
  if (freq === "daily") d.setUTCDate(d.getUTCDate() + 1); else if (freq === "weekly") d.setUTCDate(d.getUTCDate() + 7); else d.setUTCMonth(d.getUTCMonth() + 1);
  return d;
}

export interface Schedule { enabled: boolean; frequency: Frequency; nextRunAt: string | null; paused: boolean; pauseReason: string | null; researchRefresh: boolean; researchRefreshDays: number; maxRefreshPerRun: number; notifyDailySummary: boolean; notifyChannel: "in_app" | "email"; consecutiveFailures: number }
const toSchedule = (r: Record<string, unknown>): Schedule => ({ enabled: !!r.enabled, frequency: r.frequency as Frequency, nextRunAt: r.next_run_at ? new Date(r.next_run_at as string).toISOString() : null, paused: !!r.paused, pauseReason: (r.pause_reason as string | null) ?? null, researchRefresh: !!r.research_refresh, researchRefreshDays: Number(r.research_refresh_days), maxRefreshPerRun: Number(r.max_refresh_per_run), notifyDailySummary: !!r.notify_daily_summary, notifyChannel: r.notify_channel as "in_app" | "email", consecutiveFailures: Number(r.consecutive_failures) });
const TENANT = "current_setting('app.tenant_id')::uuid";

export async function loadSchedule(db: SqlDb): Promise<Schedule> {
  await db.query(`INSERT INTO discovery_schedules (tenant_id) VALUES (${TENANT}) ON CONFLICT DO NOTHING`);
  return toSchedule((await db.query("SELECT * FROM discovery_schedules")).rows[0]!);
}
export type SchedulePatch = Partial<Pick<Schedule, "enabled" | "frequency" | "researchRefresh" | "researchRefreshDays" | "maxRefreshPerRun" | "notifyDailySummary" | "notifyChannel">>;
export async function saveSchedule(db: SqlDb, patch: SchedulePatch, actor: string, now: Date): Promise<Schedule> {
  const cur = await loadSchedule(db); const next = { ...cur, ...patch };
  const nextAt = next.enabled && !cur.nextRunAt ? nextRun(next.frequency, now).toISOString() : next.enabled && patch.frequency && patch.frequency !== cur.frequency ? nextRun(next.frequency, now).toISOString() : cur.nextRunAt;
  await db.query("UPDATE discovery_schedules SET enabled = $1, frequency = $2, next_run_at = $3, research_refresh = $4, research_refresh_days = $5, max_refresh_per_run = $6, notify_daily_summary = $7, notify_channel = $8, updated_by = $9, updated_at = $10",
    [next.enabled, next.frequency, nextAt, next.researchRefresh, next.researchRefreshDays, next.maxRefreshPerRun, next.notifyDailySummary, next.notifyChannel, actor, now.toISOString()]);
  return loadSchedule(db);
}
export async function pauseSchedule(db: SqlDb, reason: string, actor: string, now: Date): Promise<Schedule> {
  await db.query("UPDATE discovery_schedules SET paused = true, pause_reason = $1, updated_by = $2, updated_at = $3", [reason.slice(0, 300), actor, now.toISOString()]);
  return loadSchedule(db);
}
export async function resumeSchedule(db: SqlDb, actor: string, now: Date): Promise<Schedule> {
  const cur = await loadSchedule(db);
  await db.query("UPDATE discovery_schedules SET paused = false, pause_reason = NULL, consecutive_failures = 0, next_run_at = $1, updated_by = $2, updated_at = $3", [cur.enabled ? nextRun(cur.frequency, now).toISOString() : cur.nextRunAt, actor, now.toISOString()]);
  return loadSchedule(db);
}

/** A source that can produce a finished scan. It persists the scan itself and reports what it cost (null = not measured). Hosted sources do not exist yet. */
export interface ScanSource { sourceId: string; name: string; estimatedCostUsd: number; acquire(): Promise<{ scanId: string; costUsd: number | null }> }
export type RunState = "not_due" | "duplicate" | "exhausted" | "lost_lease" | "ran";
export interface ScheduleRunOutcome { state: RunState; status?: "succeeded" | "partial" | "failed" | "skipped"; reason?: string; scanId?: string | null; newCount?: number; changedCount?: number; refreshQueued?: number }

const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 32);
const iso = (d: Date) => d.toISOString();

export type Health = "never_succeeded" | "healthy" | "degraded" | "failing" | "stale";
export function healthOf(h: { lastSuccessAt: Date | null; consecutiveFailures: number }, freq: Frequency, now: Date): { status: Health; text: string } {
  if (h.consecutiveFailures >= AUTO_PAUSE_AFTER) return { status: "failing", text: `Failed ${h.consecutiveFailures} times in a row.` };
  if (h.consecutiveFailures > 0) return { status: "degraded", text: `The last ${h.consecutiveFailures === 1 ? "attempt" : h.consecutiveFailures + " attempts"} failed.` };
  if (!h.lastSuccessAt) return { status: "never_succeeded", text: "No successful scan yet." };
  const days = { daily: 1, weekly: 7, monthly: 31 }[freq] * 2;
  return (now.getTime() - h.lastSuccessAt.getTime()) / 86_400_000 > days ? { status: "stale", text: "No successful scan for more than twice the chosen frequency." } : { status: "healthy", text: "The last scan succeeded." };
}
async function recordHealth(db: SqlDb, sourceId: string, ok: boolean, note: string | null, now: Date): Promise<void> {
  await db.query(`INSERT INTO discovery_source_health (tenant_id, source_id, last_success_at, last_failure_at, consecutive_failures, last_failure_note) VALUES (${TENANT}, $1, $2, $3, $4, $5)
    ON CONFLICT (tenant_id, source_id) DO UPDATE SET last_success_at = COALESCE($2, discovery_source_health.last_success_at), last_failure_at = COALESCE($3, discovery_source_health.last_failure_at),
      consecutive_failures = CASE WHEN $6 THEN 0 ELSE discovery_source_health.consecutive_failures + 1 END, last_failure_note = CASE WHEN $6 THEN NULL ELSE $5 END`,
    [sourceId, ok ? iso(now) : null, ok ? null : iso(now), ok ? 0 : 1, ok ? null : (note ?? "failed").slice(0, 300), ok]);
}

/** New businesses (never seen in an earlier scan) and operating-status changes for one finished scan. A business seen before with nothing different records nothing. */
export async function detectScanChanges(db: SqlDb, scanId: string): Promise<{ newCount: number; changedCount: number }> {
  const rows = (await db.query(
    `SELECT e.id, e.name, e.dedupe_key,
            EXISTS (SELECT 1 FROM discovered_entities p JOIN discovery_scans ps ON ps.tenant_id = p.tenant_id AND ps.id = p.scan_id JOIN discovery_scans cs ON cs.id = e.scan_id
              WHERE p.dedupe_key = e.dedupe_key AND p.decision = 'accepted' AND p.scan_id <> e.scan_id AND ps.started_at < cs.started_at) AS seen_before
       FROM discovered_entities e WHERE e.scan_id = $1 AND e.decision = 'accepted'`, [scanId])).rows;
  let newCount = 0; let changedCount = 0;
  const first = (await db.query("SELECT NOT EXISTS (SELECT 1 FROM discovery_scans WHERE id <> $1 AND status IN ('succeeded', 'partial') AND started_at < (SELECT started_at FROM discovery_scans WHERE id = $1)) AS first", [scanId])).rows[0]!.first as boolean;
  for (const r of rows) {
    const id = String(r.id);
    if (!r.seen_before) {
      if (first) continue;   // the very first scan has nothing to compare with: everything would be "new", which says nothing
      const ins = await db.query(`INSERT INTO discovery_changes (tenant_id, entity_id, kind, fingerprint, detail) VALUES (${TENANT}, $1, 'new_business', $2, $3) ON CONFLICT DO NOTHING`, [id, sha(`new:${r.dedupe_key}`), `${r.name} appeared in a scan; it was not in any earlier scan. That says nothing about whether they need your service.`]);
      newCount += ins.rowCount ?? 0;
    }
  }
  // A business we listed before that the latest scan rejects as closed: the scan drops closed places, so this is how a closure shows up. Recorded against the earlier accepted record, which still has its name.
  const closed = (await db.query(
    `SELECT DISTINCT ON (p.provider_entity_id) p.id, p.name, p.provider_entity_id AS dedupe_key
       FROM discovered_entities r JOIN discovered_entities p ON p.tenant_id = r.tenant_id AND p.provider_entity_id = r.provider_entity_id AND p.decision = 'accepted' AND p.scan_id <> r.scan_id
       JOIN discovery_scans ps ON ps.tenant_id = p.tenant_id AND ps.id = p.scan_id JOIN discovery_scans cs ON cs.id = r.scan_id
      WHERE r.scan_id = $1 AND r.decision = 'rejected' AND r.reject_reason = 'closed' AND ps.started_at < cs.started_at ORDER BY p.provider_entity_id, ps.started_at DESC`, [scanId])).rows;
  for (const c of closed) {
    const ins = await db.query(`INSERT INTO discovery_changes (tenant_id, entity_id, kind, fingerprint, detail) VALUES (${TENANT}, $1, 'operating_status_changed', $2, $3) ON CONFLICT DO NOTHING`, [String(c.id), sha(`closed:${c.dedupe_key}`), `${c.name} was listed as open in an earlier scan; the latest scan lists it as closed, according to the data source.`]);
    changedCount += ins.rowCount ?? 0;
  }
  return { newCount, changedCount };
}

/** Compares the two most recent completed research results for each business. Only differences in what pages said are reported; a repeated identical finding is not news. */
export async function detectEvidenceChanges(db: SqlDb): Promise<number> {
  const rows = (await db.query(`SELECT entity_id, (array_agg(result ORDER BY updated_at DESC))[1] AS latest, (array_agg(result ORDER BY updated_at DESC))[2] AS prev FROM discovery_research_tasks WHERE status = 'done' GROUP BY entity_id HAVING count(*) >= 2`)).rows;
  let n = 0;
  const texts = (r: unknown): Set<string> => new Set((((r as { facts?: { claim?: string }[] } | null)?.facts) ?? []).map((f) => String(f.claim ?? "")).filter(Boolean));
  for (const r of rows) {
    const a = texts(r.latest); const b = texts(r.prev);
    const added = [...a].filter((t) => !b.has(t)); const gone = [...b].filter((t) => !a.has(t));
    const name = String((await db.query("SELECT name FROM discovered_entities WHERE id = $1", [r.entity_id])).rows[0]?.name ?? "this business");
    if (added.length > 0) n += (await db.query(`INSERT INTO discovery_changes (tenant_id, entity_id, kind, fingerprint, detail) VALUES (${TENANT}, $1, 'new_evidence', $2, $3) ON CONFLICT DO NOTHING`, [r.entity_id, sha(`add:${added.sort().join("|")}`), `${name}: ${added.length} new statement${added.length === 1 ? "" : "s"} found on its own pages since the last research. Not verified, and not a sign they want your service.`])).rowCount ?? 0;
    if (gone.length > 0) n += (await db.query(`INSERT INTO discovery_changes (tenant_id, entity_id, kind, fingerprint, detail) VALUES (${TENANT}, $1, 'evidence_changed', $2, $3) ON CONFLICT DO NOTHING`, [r.entity_id, sha(`gone:${gone.sort().join("|")}`), `${name}: ${gone.length} earlier statement${gone.length === 1 ? " is" : "s are"} no longer on its pages.`])).rowCount ?? 0;
  }
  return n;
}

/** Businesses researched before whose newest completed research is older than the refresh age and that have nothing queued. Oldest first. */
async function staleResearched(db: SqlDb, days: number, limit: number, now: Date): Promise<string[]> {
  return (await db.query(`SELECT entity_id FROM discovery_research_tasks t GROUP BY entity_id
      HAVING max(updated_at) FILTER (WHERE status = 'done') < $1::timestamptz - make_interval(days => $2) AND NOT bool_or(status IN ('queued', 'running')) ORDER BY max(updated_at) FILTER (WHERE status = 'done') LIMIT $3`, [iso(now), days, limit])).rows.map((r) => String(r.entity_id));
}

/**
 * Runs the schedule once if (and only if) it is due. Claim is one atomic UPDATE, so two workers cannot both start; every later write is fenced by the lease token, so a worker that lost its lease cannot write.
 * Budgets are checked before any scan; research refresh goes through the same reserving queue as owner requests. Failures are recorded, never retried silently.
 */
export async function runDueSchedule(db: SqlDb, now: Date, deps: { source: ScanSource | null }): Promise<ScheduleRunOutcome> {
  await db.query(`UPDATE discovery_schedule_runs SET status = 'failed', reason = 'The worker stopped before this run finished.', finished_at = $1 WHERE status = 'running' AND EXISTS (SELECT 1 FROM discovery_schedules s WHERE s.tenant_id = discovery_schedule_runs.tenant_id AND (s.lease_until IS NULL OR s.lease_until < $1))`, [iso(now)]);
  const claim = (await db.query(`UPDATE discovery_schedules SET lease_until = $1::timestamptz + make_interval(mins => $2), lease_token = gen_random_uuid()
      WHERE tenant_id = ${TENANT} AND enabled AND NOT paused AND next_run_at <= $1 AND (lease_until IS NULL OR lease_until < $1) RETURNING lease_token, next_run_at, frequency, research_refresh, research_refresh_days, max_refresh_per_run, consecutive_failures`, [iso(now), LEASE_MINUTES])).rows[0];
  if (!claim) return { state: "not_due" };
  const token = String(claim.lease_token); const slot = new Date(claim.next_run_at as string); const freq = claim.frequency as Frequency;
  const held = async () => ((await db.query("SELECT 1 FROM discovery_schedules WHERE lease_token = $1 AND lease_until >= $2", [token, iso(now)])).rowCount ?? 0) === 1;
  const release = async (patch: { failures: number; pause?: string | null }) => ((await db.query("UPDATE discovery_schedules SET next_run_at = $1, lease_until = NULL, lease_token = NULL, consecutive_failures = $2, paused = paused OR $3, pause_reason = CASE WHEN $3 THEN $4 ELSE pause_reason END, updated_at = $5 WHERE lease_token = $6",
    [iso(nextRun(freq, now)), patch.failures, !!patch.pause, patch.pause ?? null, iso(now), token])).rowCount ?? 0) === 1;

  const attempt = Number((await db.query("SELECT COALESCE(max(attempt), 0) AS a FROM discovery_schedule_runs WHERE slot = $1", [iso(slot)])).rows[0]!.a) + 1;
  if (attempt > MAX_ATTEMPTS_PER_SLOT) { await release({ failures: Number(claim.consecutive_failures) }); return { state: "exhausted", reason: "This slot already failed three times; moving to the next one." }; }
  const ins = await db.query(`INSERT INTO discovery_schedule_runs (tenant_id, slot, attempt, started_at) VALUES (${TENANT}, $1, $2, $3) ON CONFLICT DO NOTHING RETURNING id`, [iso(slot), attempt, iso(now)]);
  if ((ins.rowCount ?? 0) === 0) { await db.query("UPDATE discovery_schedules SET lease_until = NULL, lease_token = NULL WHERE lease_token = $1", [token]); return { state: "duplicate" }; }
  const runId = String(ins.rows[0]!.id);
  const finish = async (o: { status: "succeeded" | "partial" | "failed" | "skipped"; reason?: string; scanId?: string | null; newCount?: number; changedCount?: number; refreshQueued?: number }, failures: number, pause?: string): Promise<ScheduleRunOutcome> => {
    if (!(await held())) return { state: "lost_lease", reason: "Another worker took over; nothing was written." };
    await db.query("UPDATE discovery_schedule_runs SET status = $2, reason = $3, scan_id = $4, new_count = $5, changed_count = $6, refresh_queued = $7, finished_at = $8 WHERE id = $1", [runId, o.status, o.reason?.slice(0, 400) ?? null, o.scanId ?? null, o.newCount ?? 0, o.changedCount ?? 0, o.refreshQueued ?? 0, iso(now)]);
    if (!(await release({ failures, pause }))) return { state: "lost_lease", reason: "The lease was lost while finishing." };
    return { state: "ran", ...o };
  };

  const budget = await loadBudget(db, now); const failures0 = Number(claim.consecutive_failures);
  const src = deps.source; let scanId: string | null = null; let newCount = 0; let changedCount = 0; const notes: string[] = []; let status: "succeeded" | "partial" | "failed" | "skipped" = "succeeded";
  if (!src) { status = "skipped"; notes.push("No scan source is connected, so no new scan was run. Hosted scanning is not enabled."); }
  else if (src.estimatedCostUsd > budget.limits.perScanUsd) { status = "skipped"; notes.push(`This scan would cost about ${formatCents(Math.round(src.estimatedCostUsd * 100))}, more than the ${formatCents(Math.round(budget.limits.perScanUsd * 100))} per-scan limit.`); }
  else if (src.estimatedCostUsd > budget.month.remainingUsd) { status = "skipped"; notes.push("This month's budget does not have room for a scan."); }
  else {
    try {
      const got = await src.acquire(); scanId = got.scanId;
      const ch = await detectScanChanges(db, got.scanId); newCount = ch.newCount; changedCount = ch.changedCount;
      await recordHealth(db, src.sourceId, true, null, now);
    } catch (err) {
      status = "failed"; const msg = err instanceof Error ? err.message : "scan failed"; notes.push(`The scan failed: ${msg.slice(0, 200)}`);
      await recordHealth(db, src.sourceId, false, msg, now);
    }
  }
  if (!(await held())) return { state: "lost_lease", reason: "Another worker took over; nothing was written." };
  let refreshQueued = 0;
  if (claim.research_refresh && status !== "failed") {
    const ids = await staleResearched(db, Number(claim.research_refresh_days), Number(claim.max_refresh_per_run), now); let skipped = 0;
    for (const id of ids) { const r = await enqueueResearch(db, id, researchVersionFor(now)); if (r === "queued") refreshQueued++; else if (r === "skipped_budget") skipped++; }
    if (skipped > 0) { notes.push(`${skipped} research refresh${skipped === 1 ? " was" : "es were"} not queued because of the spending limits.`); if (status === "succeeded") status = "partial"; }
    changedCount += await detectEvidenceChanges(db);
  }
  const failures = status === "failed" ? failures0 + 1 : status === "skipped" ? failures0 : 0;
  const pause = failures >= AUTO_PAUSE_AFTER ? `Paused automatically after ${failures} failed runs in a row. Resume it after checking the source.` : undefined;
  return finish({ status, reason: notes.join(" ") || undefined, scanId, newCount, changedCount, refreshQueued }, failures, pause);
}

export interface DailySummary {
  window: { from: string; to: string };
  automation: { scheduleEnabled: boolean; paused: boolean; lastRun: { status: string; at: string; reason: string | null } | null; text: string };
  newBusinesses: number; changes: { kind: string; detail: string; at: string }[]; researchCompleted: number; outcomesRecorded: number;
  waitingForApproval: { count: number; text: string };
  spend: { todayUsd: number; reservedUsd: number; remainingMonthUsd: number };
  cannotDetect: { label: string; why: string }[];
  notifications: { dailySummary: boolean; channel: "in_app" | "email"; text: string };
}
/** Drafts awaiting a decision, from stored state. Without the autopilot tables (0059) or with preparation off and nothing stored, it says drafting is off rather than implying a queue exists. */
async function waitingFor(db: SqlDb): Promise<{ count: number; text: string }> {
  if (!(await db.query("SELECT to_regclass('public.autopilot_drafts') IS NOT NULL AS ok")).rows[0]?.ok) return { count: 0, text: "Nothing is waiting for your approval. Message drafting is not switched on." };
  const n = Number((await db.query("SELECT count(*)::int AS n FROM autopilot_drafts WHERE status = 'prepared' AND recipient IS NOT NULL")).rows[0]!.n);
  if (n > 0) return { count: n, text: `${n} draft${n === 1 ? " is" : "s are"} waiting for your review. Nothing is sent until you approve it.` };
  const on = (await db.query("SELECT message_preparation AS on FROM autopilot_settings")).rows[0]?.on === true;
  return { count: 0, text: on ? "Nothing is waiting for your approval." : "Nothing is waiting for your approval. Message drafting is not switched on." };
}
/** Built from stored state only. It never implies that a disabled worker is running, and an empty day says so. */
export async function buildDailySummary(db: SqlDb, now: Date): Promise<DailySummary> {
  const from = new Date(now.getTime() - 86_400_000); const sch = await loadSchedule(db); const b = await loadBudget(db, now);
  const ch = (await db.query("SELECT kind, detail, observed_at FROM discovery_changes WHERE observed_at > $1 AND observed_at <= $2 ORDER BY observed_at DESC LIMIT 20", [iso(from), iso(now)])).rows;
  const lastRun = (await db.query("SELECT status, reason, COALESCE(finished_at, started_at) AS at FROM discovery_schedule_runs ORDER BY started_at DESC LIMIT 1")).rows[0];
  const researched = Number((await db.query("SELECT count(*)::int AS n FROM discovery_research_tasks WHERE status = 'done' AND updated_at > $1 AND updated_at <= $2", [iso(from), iso(now)])).rows[0]!.n);
  const outcomes = Number((await db.query("SELECT count(*)::int AS n FROM discovery_outcome_events WHERE occurred_at > $1 AND occurred_at <= $2 AND kind <> 'outcome_corrected'", [iso(from), iso(now)])).rows[0]!.n);
  const waiting = await waitingFor(db);
  return {
    window: { from: iso(from), to: iso(now) },
    automation: { scheduleEnabled: sch.enabled, paused: sch.paused, lastRun: lastRun ? { status: String(lastRun.status), at: new Date(lastRun.at as string).toISOString(), reason: (lastRun.reason as string | null) ?? null } : null,
      text: !sch.enabled ? "Scheduled scanning is off." : sch.paused ? `Scheduled scanning is paused${sch.pauseReason ? `: ${sch.pauseReason}` : "."}` : HOSTED_ACTIVATION ? "Scheduled scanning is on." : "Scheduled scanning is set up, but nothing runs it in this environment yet, so no scheduled scan will happen." },
    newBusinesses: ch.filter((c) => c.kind === "new_business").length, changes: ch.map((c) => ({ kind: String(c.kind), detail: String(c.detail), at: new Date(c.observed_at as string).toISOString() })),
    researchCompleted: researched, outcomesRecorded: outcomes,
    waitingForApproval: waiting,
    spend: { todayUsd: b.day.actualUsd, reservedUsd: b.day.reservedUsd, remainingMonthUsd: b.month.remainingUsd },
    cannotDetect: UNAVAILABLE_CHANGES,
    notifications: { dailySummary: sch.notifyDailySummary, channel: sch.notifyChannel, text: sch.notifyDailySummary ? (sch.notifyChannel === "email" ? "You asked for this summary by email. Email delivery is not switched on, so it appears only here." : "This summary appears here.") : "Summary notifications are off. This page is always available." },
  };
}
