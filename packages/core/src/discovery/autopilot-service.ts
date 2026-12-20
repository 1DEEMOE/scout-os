import { z } from "zod";
import type { Tx } from "@wos/db";
import { recordAudit } from "../audit";
import { requireFeature } from "../billing/plans";
import { checkSuppression } from "../compliance/suppression-gate";
import { AppError } from "../errors";
import { ANY_ROLE, inOrg, requireRole, STAFF } from "../org/access";
import { addExclusion, APPROVAL_VALID_DAYS, CONTROLS, createMockProvider, decideDraft, executeDraft, LIVE_SENDING_AVAILABLE, loadSettings, prepareDraft, proposeFollowUps, removeExclusion, runResearchAutomation, saveSettings, sqlSafeguards, type Settings as AutopilotSettings, type DraftKind } from "./autopilot";
import { loadSchedule } from "./continuous";
import type { SqlDb } from "./persist";

type User = { actorUserId: string; orgId: string };
type Role = "owner" | "admin" | "member" | "viewer";
const db = (tx: Tx): SqlDb => (tx as unknown as { raw: SqlDb }).raw;
const gate = async (tx: Tx, input: User, roles: readonly Role[], action: string) => { await requireRole(tx, input.orgId, input.actorUserId, roles as never, action); await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, action); };
const CONTROL: readonly Role[] = ["owner", "admin"];
const guards = (tx: Tx, orgId: string) => sqlSafeguards(db(tx), async (email) => { await checkSuppression(tx, orgId, "email", email); });   // the platform's own gate, on top of the lists
const senderName = async (q: SqlDb) => String((await q.query("SELECT name FROM organizations WHERE id = current_setting('app.tenant_id')::uuid")).rows[0]?.name ?? "our team").slice(0, 80);
const audit = (tx: Tx, input: User, action: string, metadata: Record<string, unknown> = {}) => recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: `scout.autopilot.${action}`, tier: 1, outcome: "success", metadata });

export interface AutopilotView {
  settings: AutopilotSettings; controls: typeof CONTROLS; liveSending: boolean; discoveryScheduleOn: boolean;
  /** Days an approval stays valid before send time (the same constant execution enforces). */
  approvalValidDays: number;
  categories: string[];
  exclusions: { providerEntityId: string; name: string; reason: string | null }[];
  drafts: { id: string; entityId: string; business: string; kind: string; recipient: string | null; subject: string; body: string; evidence: { quote: string; url: string }[]; status: string; statusReason: string | null; composer: string; preparedAt: string; decidedAt: string | null }[];
  events: { control: string; action: string; outcome: string; reason: string; at: string; business: string | null }[];
  businesses: { id: string; name: string; category: string | null }[];
}
export async function getAutopilot(input: User): Promise<AutopilotView> {
  return inOrg(input.orgId, async (tx) => {
    await gate(tx, input, ANY_ROLE, "scout.autopilot");
    const q = db(tx); const settings = await loadSettings(q); const sch = await loadSchedule(q);
    const categories = (await q.query("SELECT DISTINCT category FROM discovered_entities WHERE decision = 'accepted' AND category IS NOT NULL ORDER BY 1")).rows.map((r) => String(r.category));
    const exclusions = (await q.query("SELECT provider_entity_id, name, reason FROM autopilot_exclusions ORDER BY created_at DESC")).rows.map((r) => ({ providerEntityId: String(r.provider_entity_id), name: String(r.name), reason: (r.reason as string | null) ?? null }));
    const drafts = (await q.query("SELECT d.id, d.entity_id, e.name, d.kind, d.recipient, d.subject, d.body, d.evidence, d.status, d.status_reason, d.composer, d.prepared_at, d.decided_at FROM autopilot_drafts d JOIN discovered_entities e ON e.tenant_id = d.tenant_id AND e.id = d.entity_id ORDER BY d.prepared_at DESC LIMIT 30")).rows
      .map((r) => ({ id: String(r.id), entityId: String(r.entity_id), business: String(r.name), kind: String(r.kind), recipient: (r.recipient as string | null) ?? null, subject: String(r.subject), body: String(r.body), evidence: ((r.evidence as { quote: string; url: string }[]) ?? []).map((x) => ({ quote: x.quote, url: x.url })), status: String(r.status), statusReason: (r.status_reason as string | null) ?? null, composer: String(r.composer), preparedAt: new Date(r.prepared_at as string).toISOString(), decidedAt: r.decided_at ? new Date(r.decided_at as string).toISOString() : null }));
    const events = (await q.query("SELECT v.control, v.action, v.outcome, v.reason, v.at, e.name FROM autopilot_events v LEFT JOIN discovered_entities e ON e.tenant_id = v.tenant_id AND e.id = v.entity_id ORDER BY v.at DESC, v.id DESC LIMIT 40")).rows
      .map((r) => ({ control: String(r.control), action: String(r.action), outcome: String(r.outcome), reason: String(r.reason), at: new Date(r.at as string).toISOString(), business: (r.name as string | null) ?? null }));
    const businesses = (await q.query("SELECT DISTINCT ON (e.provider_entity_id) e.id, e.name, e.category FROM discovered_entities e JOIN discovery_scans s ON s.id = e.scan_id WHERE e.decision = 'accepted' ORDER BY e.provider_entity_id, s.started_at DESC, e.created_at DESC, e.id LIMIT 200")).rows.map((r) => ({ id: String(r.id), name: String(r.name), category: (r.category as string | null) ?? null }));
    return { settings, controls: CONTROLS, liveSending: LIVE_SENDING_AVAILABLE, discoveryScheduleOn: sch.enabled && !sch.paused, approvalValidDays: APPROVAL_VALID_DAYS, categories, exclusions, drafts, events, businesses };
  });
}

const patchSchema = z.object({ researchAutomation: z.boolean().optional(), messagePreparation: z.boolean().optional(), communicationExecution: z.boolean().optional(), followupAutomation: z.boolean().optional(), approvedCategories: z.array(z.string().trim().min(1).max(120)).max(50).optional(), dailyDraftLimit: z.number().int().min(1).max(50).optional(), dailySendLimit: z.number().int().min(1).max(50).optional(), dailyResearchLimit: z.number().int().min(1).max(100).optional(), followupAfterDays: z.number().int().min(3).max(60).optional() }).strict();
export async function updateAutopilot(input: User & { patch: unknown }): Promise<AutopilotSettings> {
  return inOrg(input.orgId, async (tx) => {
    await gate(tx, input, CONTROL, "scout.autopilot.update");
    const p = patchSchema.safeParse(input.patch); if (!p.success) throw new AppError("VALIDATION", "Those settings are not valid");
    const s = await saveSettings(db(tx), p.data, input.actorUserId, new Date());
    await audit(tx, input, "settings", { changed: Object.keys(p.data) }); return s;
  });
}
export async function excludeBusiness(input: User & { entityId: string; reason?: string }): Promise<{ ok: true }> {
  return inOrg(input.orgId, async (tx) => {
    await gate(tx, input, STAFF, "scout.autopilot.exclude");
    const id = z.uuid().safeParse(input.entityId); if (!id.success) throw new AppError("NOT_FOUND", "Business not found");
    if (!(await addExclusion(db(tx), id.data, input.reason?.trim(), input.actorUserId))) throw new AppError("NOT_FOUND", "Business not found");
    await audit(tx, input, "exclude", { entityId: id.data }); return { ok: true as const };
  });
}
export async function unexcludeBusiness(input: User & { providerEntityId: string }): Promise<{ ok: true }> {
  return inOrg(input.orgId, async (tx) => { await gate(tx, input, STAFF, "scout.autopilot.exclude"); await removeExclusion(db(tx), z.string().min(1).max(200).parse(input.providerEntityId), input.actorUserId); await audit(tx, input, "unexclude"); return { ok: true as const }; });
}
const KINDS = ["introduction", "partnership_inquiry", "follow_up", "inbound_response", "appointment_request", "quote_request", "conversation_summary", "handoff"] as const;
export async function prepareDraftFor(input: User & { entityId: string; kind: string }): Promise<{ state: string; reason?: string; draftId?: string }> {
  return inOrg(input.orgId, async (tx) => {
    await gate(tx, input, STAFF, "scout.autopilot.prepare");
    const v = z.object({ entityId: z.uuid(), kind: z.enum(KINDS) }).safeParse(input); if (!v.success) throw new AppError("VALIDATION", "That kind of draft is not available");
    const q = db(tx); const out = await prepareDraft(q, { entityId: v.data.entityId, kind: v.data.kind as DraftKind, actor: input.actorUserId, sender: await senderName(q), now: new Date(), safeguards: guards(tx, input.orgId) });
    await audit(tx, input, "prepare", { kind: v.data.kind, state: out.state }); return out;
  });
}
export async function decideDraftFor(input: User & { draftId: string; decision: string }): Promise<{ ok: boolean; reason?: string }> {
  return inOrg(input.orgId, async (tx) => {
    await gate(tx, input, STAFF, "scout.autopilot.decide");
    const v = z.object({ draftId: z.uuid(), decision: z.enum(["approve", "reject"]) }).safeParse(input); if (!v.success) throw new AppError("VALIDATION", "Choose approve or reject");
    const out = await decideDraft(db(tx), v.data.draftId, v.data.decision, input.actorUserId, new Date(), guards(tx, input.orgId));
    await audit(tx, input, v.data.decision, { draftId: v.data.draftId, ok: out.ok }); return out;
  });
}
export async function sendDraftFor(input: User & { draftId: string }): Promise<{ state: string; reason?: string }> {
  return inOrg(input.orgId, async (tx) => {
    await gate(tx, input, STAFF, "scout.autopilot.send");
    const id = z.uuid().safeParse(input.draftId); if (!id.success) throw new AppError("NOT_FOUND", "Draft not found");
    const out = await executeDraft(db(tx), id.data, { actor: input.actorUserId, now: new Date(), provider: createMockProvider(), safeguards: guards(tx, input.orgId) });
    await audit(tx, input, "send", { draftId: id.data, state: out.state, provider: "mock" }); return out;
  });
}
export async function runFollowUpsNow(input: User): Promise<{ considered: number; prepared: number; refused: number }> {
  return inOrg(input.orgId, async (tx) => { await gate(tx, input, STAFF, "scout.autopilot.followups"); const q = db(tx); const out = await proposeFollowUps(q, { actor: input.actorUserId, sender: await senderName(q), now: new Date(), safeguards: guards(tx, input.orgId) }); await audit(tx, input, "followups", out); return out; });
}
export async function runResearchNow(input: User): Promise<{ queued: number; skippedBudget: number; stoppedAtLimit: boolean }> {
  return inOrg(input.orgId, async (tx) => { await gate(tx, input, STAFF, "scout.autopilot.research"); const out = await runResearchAutomation(db(tx), { actor: input.actorUserId, now: new Date() }); await audit(tx, input, "research", out); return out; });
}
