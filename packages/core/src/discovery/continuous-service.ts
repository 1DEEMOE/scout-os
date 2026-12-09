import { z } from "zod";
import type { Tx } from "@wos/db";
import { recordAudit } from "../audit";
import { requireFeature } from "../billing/plans";
import { AppError } from "../errors";
import { ANY_ROLE, inOrg, requireRole } from "../org/access";
import { buildDailySummary, healthOf, HOSTED_ACTIVATION, loadSchedule, pauseSchedule, resumeSchedule, saveSchedule, UNAVAILABLE_CHANGES, type DailySummary, type Frequency, type Health, type Schedule } from "./continuous";
import type { SqlDb } from "./persist";

type User = { actorUserId: string; orgId: string };
const db = (tx: Tx): SqlDb => (tx as unknown as { raw: SqlDb }).raw;
const gate = async (tx: Tx, input: User, roles: readonly ("owner" | "admin" | "member" | "viewer")[], action: string) => { await requireRole(tx, input.orgId, input.actorUserId, roles as never, action); await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, action); };
const CONTROL = ["owner", "admin"] as const;   // changing automation is an owner/admin decision

export interface ContinuousView {
  schedule: Schedule; hostedActivation: boolean; activationText: string;
  runs: { status: string; at: string; reason: string | null; newCount: number; changedCount: number; refreshQueued: number }[];
  sources: { label: string; health: Health; text: string; lastSuccessAt: string | null }[];
  cannotDetect: typeof UNAVAILABLE_CHANGES;
}
export async function getContinuous(input: User): Promise<ContinuousView> {
  return inOrg(input.orgId, async (tx) => {
    await gate(tx, input, ["owner", "admin", "member", "viewer"], "scout.continuous");
    const q = db(tx); const schedule = await loadSchedule(q); const now = new Date();
    const runs = (await q.query("SELECT status, reason, COALESCE(finished_at, started_at) AS at, new_count, changed_count, refresh_queued FROM discovery_schedule_runs ORDER BY started_at DESC LIMIT 15")).rows
      .map((r) => ({ status: String(r.status), at: new Date(r.at as string).toISOString(), reason: (r.reason as string | null) ?? null, newCount: Number(r.new_count), changedCount: Number(r.changed_count), refreshQueued: Number(r.refresh_queued) }));
    const sources = (await q.query("SELECT s.label, h.last_success_at, COALESCE(h.consecutive_failures, 0) AS f FROM intelligence_sources s LEFT JOIN discovery_source_health h ON h.tenant_id = s.tenant_id AND h.source_id = s.id WHERE s.kind = 'overture_places'")).rows
      .map((r) => { const h = healthOf({ lastSuccessAt: r.last_success_at ? new Date(r.last_success_at as string) : null, consecutiveFailures: Number(r.f) }, schedule.frequency, now); return { label: String(r.label), health: h.status, text: h.text, lastSuccessAt: r.last_success_at ? new Date(r.last_success_at as string).toISOString() : null }; });
    return { schedule, hostedActivation: HOSTED_ACTIVATION, activationText: "Scheduled scans are not run by anything in this environment. These settings are saved and ready, but nothing starts a scan until hosted scanning is separately turned on.", runs, sources, cannotDetect: UNAVAILABLE_CHANGES };
  });
}

const patchSchema = z.object({ enabled: z.boolean().optional(), frequency: z.enum(["daily", "weekly", "monthly"]).optional(), researchRefresh: z.boolean().optional(), researchRefreshDays: z.number().int().min(14).max(365).optional(), maxRefreshPerRun: z.number().int().min(1).max(100).optional(), notifyDailySummary: z.boolean().optional(), notifyChannel: z.enum(["in_app", "email"]).optional() }).strict();
export async function updateContinuous(input: User & { patch: unknown }): Promise<Schedule> {
  return inOrg(input.orgId, async (tx) => {
    await gate(tx, input, CONTROL, "scout.continuous.update");
    const p = patchSchema.safeParse(input.patch); if (!p.success) throw new AppError("VALIDATION", "Those settings are not valid");
    const q = db(tx); const before = await loadSchedule(q);
    const after = await saveSchedule(q, p.data, input.actorUserId, new Date());
    await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "scout.continuous.update", tier: 1, outcome: "success", metadata: { before: { enabled: before.enabled, frequency: before.frequency as Frequency, researchRefresh: before.researchRefresh }, after: { enabled: after.enabled, frequency: after.frequency, researchRefresh: after.researchRefresh } } });
    return after;
  });
}
export async function setContinuousPaused(input: User & { paused: boolean; reason?: string }): Promise<Schedule> {
  return inOrg(input.orgId, async (tx) => {
    await gate(tx, input, CONTROL, "scout.continuous.pause");
    const q = db(tx); const now = new Date();
    const s = input.paused ? await pauseSchedule(q, (input.reason ?? "Paused by you").trim().slice(0, 300) || "Paused by you", input.actorUserId, now) : await resumeSchedule(q, input.actorUserId, now);
    await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: input.paused ? "scout.continuous.paused" : "scout.continuous.resumed", tier: 1, outcome: "success", metadata: {} });
    return s;
  });
}
export async function getDailySummary(input: User): Promise<DailySummary> {
  return inOrg(input.orgId, async (tx) => { await gate(tx, input, ANY_ROLE, "scout.continuous.summary"); return buildDailySummary(db(tx), new Date()); });
}
