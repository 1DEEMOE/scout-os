import { z } from "zod";
import type { Tx } from "@wos/db";
import { recordAudit } from "../audit";
import { requireFeature } from "../billing/plans";
import { AppError } from "../errors";
import { ANY_ROLE, inOrg, requireRole, STAFF } from "../org/access";
import { buildPeriodReport, resolveTimezone, type PeriodKey, type PeriodReport } from "./period-report";
import { loadEvents, voidedIds, loadPolicy, loadRevenueReport, appendManualOutcome, OWNER_KINDS, type Policy, type RevenueReport } from "./outcomes";
import type { SqlDb } from "./persist";

type User = { actorUserId: string; orgId: string };
const db = (tx: Tx): SqlDb => (tx as unknown as { raw: SqlDb }).raw;
const gate = async (tx: Tx, input: User, roles: typeof STAFF, action: string) => { await requireRole(tx, input.orgId, input.actorUserId, roles, action); await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, action); };

/** Read-only period report. Same gate as the all-history report; the workspace time zone comes from the organization, falling back to UTC (and says so). */
export async function getPeriodReport(input: User & { period: PeriodKey; now?: Date }): Promise<PeriodReport> {
  return inOrg(input.orgId, async (tx) => {
    await gate(tx, input, ANY_ROLE, "scout.results");
    const q = db(tx);
    const tzRow = (await q.query("SELECT timezone FROM organizations WHERE id = current_setting('app.tenant_id')::uuid")).rows[0] as { timezone: string | null } | undefined;
    const { tz, isDefault } = resolveTimezone(tzRow?.timezone);
    return buildPeriodReport(await loadEvents(q), await loadPolicy(q), input.period, (input.now ?? new Date()).getTime(), tz, isDefault);
  });
}

export async function getRevenueReport(input: User): Promise<RevenueReport> {
  return inOrg(input.orgId, async (tx) => { await gate(tx, input, ANY_ROLE, "scout.results"); return loadRevenueReport(db(tx)); });
}

/** Records something that happened, as reported by the owner (source "manual"; the app cannot write confirmed-payment events). Append-only. Contacts no one. */
export async function recordOutcomeEvent(input: User & { entityId: string; kind: string; amountUsd?: number; note?: string; idempotencyKey?: string }): Promise<{ ok: true; duplicate: boolean }> {
  return inOrg(input.orgId, async (tx) => {
    await gate(tx, input, STAFF, "scout.outcome");
    const v = z.object({ entityId: z.uuid(), kind: z.enum(OWNER_KINDS), amountUsd: z.number().finite().positive().max(10_000_000).optional(), note: z.string().trim().max(500).optional(), idempotencyKey: z.string().trim().min(1).max(100).optional() }).safeParse(input);
    if (!v.success) throw new AppError("VALIDATION", "That outcome is not valid");
    const { entityId, kind, idempotencyKey } = v.data; const note = v.data.note || undefined; const cents = v.data.amountUsd === undefined ? undefined : Math.round(v.data.amountUsd * 100);
    const q = db(tx);
    if (!(await q.query("SELECT 1 FROM discovered_entities WHERE id = $1 AND decision = 'accepted'", [entityId])).rows[0]) throw new AppError("NOT_FOUND", "Business not found");
    const r = await appendManualOutcome(q, { entityId, kind, cents, note, actor: input.actorUserId, idempotencyKey });
    if (r.duplicate) return { ok: true as const, duplicate: true };
    if (r.problem) throw new AppError(r.problem.includes("already") || r.problem.includes("identical") ? "CONFLICT" : "VALIDATION", r.problem);
    await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: `scout.outcome.${kind}`, tier: 1, outcome: "success", metadata: { entityId } });
    return { ok: true as const, duplicate: false };
  });
}

/** Voids an earlier entry without touching it: a new 'outcome_corrected' event points at it and the reason is kept. Voiding the correction restores the original. */
export async function correctOutcomeEvent(input: User & { eventId: string; reason: string }): Promise<{ ok: true }> {
  return inOrg(input.orgId, async (tx) => {
    await gate(tx, input, STAFF, "scout.outcome.correct");
    const v = z.object({ eventId: z.uuid(), reason: z.string().trim().min(5).max(500) }).safeParse(input);
    if (!v.success) throw new AppError("VALIDATION", "Give a reason of at least 5 characters");
    const q = db(tx);
    const target = (await q.query("SELECT id, entity_id, kind FROM discovery_outcome_events WHERE id = $1", [v.data.eventId])).rows[0];
    if (!target) throw new AppError("NOT_FOUND", "Entry not found");
    const entityId = String(target.entity_id); const hist = (await loadEvents(q, entityId)).get(entityId) ?? [];
    if (voidedIds(hist).has(v.data.eventId)) throw new AppError("CONFLICT", "That entry was already corrected");
    await q.query("INSERT INTO discovery_outcome_events (tenant_id, entity_id, kind, actor_id, note, source, corrects_event_id) VALUES (current_setting('app.tenant_id')::uuid, $1, 'outcome_corrected', $2, $3, 'manual', $4)", [entityId, input.actorUserId, v.data.reason, v.data.eventId]);
    await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "scout.outcome.corrected", tier: 1, outcome: "success", metadata: { entityId, eventId: v.data.eventId } });
    return { ok: true as const };
  });
}

/** Adds a new attribution policy version. Old versions are kept; the report names the version that produced its numbers. */
export async function setAttributionPolicy(input: User & { windowDays: number; reason: string }): Promise<Policy> {
  return inOrg(input.orgId, async (tx) => {
    await gate(tx, input, ["owner", "admin"], "scout.policy");
    const v = z.object({ windowDays: z.number().int().min(7).max(730), reason: z.string().trim().min(5).max(300) }).safeParse(input);
    if (!v.success) throw new AppError("VALIDATION", "Use a window of 7 to 730 days and give a reason");
    const q = db(tx); const cur = await loadPolicy(q); const next = cur.version + 1;
    await q.query("INSERT INTO discovery_attribution_policies (tenant_id, version, window_days, reason, created_by) VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4)", [next, v.data.windowDays, v.data.reason, input.actorUserId]);
    await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "scout.policy.set", tier: 1, outcome: "success", metadata: { version: next, windowDays: v.data.windowDays, previousWindowDays: cur.windowDays } });
    return { version: next, windowDays: v.data.windowDays };
  });
}

export interface OutcomeEntry { id: string; entityId: string; kind: string; amountUsd: number | null; note: string | null; at: string; source: "manual" | "payment_confirmed"; voided: boolean }
/** Recorded entries for the businesses on the Radar, newest first. Corrections are folded in: a voided entry is shown as voided, never hidden. */
/** With `entityId`, only that business's entries (no workspace-wide cap applies to it); without it, the most recent 500 across the workspace. */
export async function listOutcomeEntries(input: User & { entityId?: string }): Promise<OutcomeEntry[]> {
  return inOrg(input.orgId, async (tx) => {
    await gate(tx, input, ANY_ROLE, "scout.results");
    const only = input.entityId === undefined ? undefined : z.uuid().safeParse(input.entityId);
    if (only && !only.success) return [];
    const by = await loadEvents(db(tx), only?.data); const out: OutcomeEntry[] = [];
    for (const [entityId, evs] of by) {
      const voided = voidedIds(evs);
      for (const e of evs) if (e.kind !== "outcome_corrected" && OWNER_KINDS.includes(e.kind as never)) out.push({ id: e.id!, entityId, kind: e.kind, amountUsd: e.amountCents === null ? null : e.amountCents / 100, note: null, at: e.at.toISOString(), source: e.source === "payment_confirmed" ? "payment_confirmed" : "manual", voided: voided.has(e.id!) });
    }
    return out.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 500);
  });
}
