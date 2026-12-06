import { createHash } from "node:crypto";
import type { SqlDb } from "./persist";
import { enqueueResearch } from "./research-enqueue";
import { researchVersionFor } from "./radar";

/**
 * Acquisition Autopilot. Five independent controls, all OFF by default. It can research, and it can prepare drafts for a person to review. In this release it can NOT reach anyone:
 * the only provider is a labelled mock, and a send needs a person's approval on that exact draft plus a fresh permission and suppression check at send time.
 * Public contact details are never consent. Every decision, including each refusal, is written to an append-only log with its reason.
 */
export const LIVE_SENDING_AVAILABLE = false;
const TENANT = "current_setting('app.tenant_id')::uuid";
export const APPROVAL_VALID_DAYS = 7;

export const CONTROLS: { key: "discovery" | "research" | "message_preparation" | "communication" | "followup"; title: string; does: string; needs: string; cannot: string; limit: string }[] = [
  { key: "discovery", title: "Look for new businesses", does: "Runs your discovery schedule and records what is new.", needs: "A connected scan source and a schedule you turned on (see Scheduled discovery).", cannot: "Cannot contact anyone.", limit: "Per-scan and monthly budget." },
  { key: "research", title: "Research businesses", does: "Researches businesses in your approved categories that have not been researched.", needs: "At least one approved category, and room in the research budget.", cannot: "Cannot contact anyone. Reads only the business's own public pages.", limit: "Daily research limit and the research budget." },
  { key: "message_preparation", title: "Prepare drafts", does: "Writes a draft for you to review, using the business's own published words with their sources.", needs: "Finished research with evidence, an approved category, and a recorded permission to contact.", cannot: "Cannot send. Cannot claim a business needs something.", limit: "Daily draft limit." },
  { key: "communication", title: "Send approved drafts", does: "Hands a draft YOU approved to the sending provider.", needs: "Your approval on that exact draft, and permission still on record when it is sent.", cannot: "Not live: this release has only a labelled test provider, so nothing reaches anyone. A business on your do-not-contact list is never sent to.", limit: "Daily send limit." },
  { key: "followup", title: "Prepare follow-ups", does: "Prepares a follow-up draft when a sent introduction has had no reply.", needs: "Preparing drafts must be on. Each follow-up still needs your approval.", cannot: "Cannot send. At most one follow-up per business.", limit: "Counts toward the daily draft limit." },
];

export interface Settings { researchAutomation: boolean; messagePreparation: boolean; communicationExecution: boolean; followupAutomation: boolean; approvedCategories: string[]; dailyDraftLimit: number; dailySendLimit: number; dailyResearchLimit: number; followupAfterDays: number }
const toSettings = (r: Record<string, unknown>): Settings => ({ researchAutomation: !!r.research_automation, messagePreparation: !!r.message_preparation, communicationExecution: !!r.communication_execution, followupAutomation: !!r.followup_automation, approvedCategories: (r.approved_categories as string[]) ?? [], dailyDraftLimit: Number(r.daily_draft_limit), dailySendLimit: Number(r.daily_send_limit), dailyResearchLimit: Number(r.daily_research_limit), followupAfterDays: Number(r.followup_after_days) });
export async function loadSettings(db: SqlDb): Promise<Settings> {
  await db.query(`INSERT INTO autopilot_settings (tenant_id) VALUES (${TENANT}) ON CONFLICT DO NOTHING`);
  return toSettings((await db.query("SELECT * FROM autopilot_settings")).rows[0]!);
}
export type SettingsPatch = Partial<Settings>;
export async function saveSettings(db: SqlDb, patch: SettingsPatch, actor: string, now: Date): Promise<Settings> {
  const cur = await loadSettings(db); const n = { ...cur, ...patch };
  await db.query("UPDATE autopilot_settings SET research_automation = $1, message_preparation = $2, communication_execution = $3, followup_automation = $4, approved_categories = $5, daily_draft_limit = $6, daily_send_limit = $7, daily_research_limit = $8, followup_after_days = $9, updated_by = $10, updated_at = $11",
    [n.researchAutomation, n.messagePreparation, n.communicationExecution, n.followupAutomation, [...new Set(n.approvedCategories.map((c) => c.trim()).filter(Boolean))].slice(0, 50), n.dailyDraftLimit, n.dailySendLimit, n.dailyResearchLimit, n.followupAfterDays, actor, now.toISOString()]);
  const changed = (Object.keys(n) as (keyof Settings)[]).filter((k) => JSON.stringify(n[k]) !== JSON.stringify(cur[k]));
  if (changed.length) await logEvent(db, { control: "settings", action: "settings_changed", outcome: "performed", reason: `You changed: ${changed.join(", ")}.`, actor });
  return loadSettings(db);
}

export interface EventIn { control: "discovery" | "research" | "message_preparation" | "communication" | "followup" | "settings"; action: string; outcome: "performed" | "recommended" | "blocked" | "skipped"; reason: string; entityId?: string | null; draftId?: string | null; actor: string }
export async function logEvent(db: SqlDb, e: EventIn): Promise<void> {
  await db.query(`INSERT INTO autopilot_events (tenant_id, control, action, outcome, reason, entity_id, draft_id, actor) VALUES (${TENANT}, $1, $2, $3, $4, $5, $6, $7)`, [e.control, e.action, e.outcome, e.reason.slice(0, 400), e.entityId ?? null, e.draftId ?? null, e.actor.slice(0, 200)]);
}
/** Atomically takes one slot of a daily limit. One statement, so concurrent workers cannot exceed it. */
export async function takeSlot(db: SqlDb, what: "research" | "draft" | "send", limit: number, now: Date): Promise<boolean> {
  const r = await db.query(`INSERT INTO autopilot_usage (tenant_id, day, what, n) VALUES (${TENANT}, ($1::timestamptz AT TIME ZONE 'UTC')::date, $2, 1) ON CONFLICT (tenant_id, day, what) DO UPDATE SET n = autopilot_usage.n + 1 WHERE autopilot_usage.n < $3 RETURNING n`, [now.toISOString(), what, limit]);
  return (r.rowCount ?? 0) === 1;
}
const giveBack = (db: SqlDb, what: "research" | "draft" | "send", now: Date) => db.query("UPDATE autopilot_usage SET n = GREATEST(n - 1, 0) WHERE day = ($1::timestamptz AT TIME ZONE 'UTC')::date AND what = $2", [now.toISOString(), what]);

export async function addExclusion(db: SqlDb, entityId: string, reason: string | undefined, actor: string): Promise<boolean> {
  const e = (await db.query("SELECT provider_entity_id, name FROM discovered_entities WHERE id = $1 AND decision = 'accepted'", [entityId])).rows[0]; if (!e) return false;
  await db.query(`INSERT INTO autopilot_exclusions (tenant_id, provider_entity_id, name, reason, created_by) VALUES (${TENANT}, $1, $2, $3, $4) ON CONFLICT DO NOTHING`, [e.provider_entity_id, e.name, reason?.slice(0, 300) ?? null, actor]);
  await logEvent(db, { control: "settings", action: "business_excluded", outcome: "performed", reason: `${e.name} is excluded from all automation.`, entityId, actor }); return true;
}
export async function removeExclusion(db: SqlDb, providerEntityId: string, actor: string): Promise<void> {
  const r = (await db.query("DELETE FROM autopilot_exclusions WHERE provider_entity_id = $1 RETURNING name", [providerEntityId])).rows[0];
  if (r) await logEvent(db, { control: "settings", action: "exclusion_removed", outcome: "performed", reason: `${r.name} is no longer excluded.`, actor });
}

/** Permission and suppression for one email address. `authoritative` is the platform's own suppression gate; when it throws, the address is treated as suppressed (fail closed). */
export interface Safeguards { emailStatus(email: string): Promise<"permitted" | "not_permitted" | "suppressed"> }
export function sqlSafeguards(db: SqlDb, authoritative?: (email: string) => Promise<void>): Safeguards {
  return { async emailStatus(email) {
    const e = email.trim().toLowerCase();
    try { if (authoritative) await authoritative(e); } catch { return "suppressed"; }
    if ((await db.query("SELECT 1 FROM suppression_list WHERE channel = 'email' AND value = $1", [e])).rowCount) return "suppressed";
    return (await db.query("SELECT 1 FROM communication_permissions WHERE channel = 'email' AND value = $1 AND revoked_at IS NULL", [e])).rowCount ? "permitted" : "not_permitted";
  } };
}

export type DraftKind = "introduction" | "partnership_inquiry" | "follow_up" | "inbound_response" | "appointment_request" | "quote_request" | "conversation_summary" | "handoff";
export const OUTBOUND: ReadonlySet<DraftKind> = new Set(["introduction", "partnership_inquiry", "follow_up", "inbound_response", "appointment_request", "quote_request"]);
interface Fact { quote: string; url: string; usable?: boolean; topic?: string }
export interface Ctx { id: string; name: string; category: string | null; providerId: string; facts: Fact[]; emails: string[]; demand: { text: string; sourceUrl?: string }[]; events: { kind: string; at: Date }[]; sentKinds: string[]; excluded: boolean; dismissed: boolean }
export async function loadCtx(db: SqlDb, entityId: string): Promise<Ctx | null> {
  const e = (await db.query("SELECT id, name, category, provider_entity_id FROM discovered_entities WHERE id = $1 AND decision = 'accepted'", [entityId])).rows[0]; if (!e) return null;
  const t = (await db.query("SELECT result FROM discovery_research_tasks WHERE entity_id = $1 AND status = 'done' ORDER BY updated_at DESC LIMIT 1", [entityId])).rows[0]?.result as { facts?: Fact[]; contacts?: { type: string; value: string }[]; gap?: { documentedDemand?: { text: string; sourceUrl?: string }[] } } | undefined;
  const evs = (await db.query("SELECT kind, occurred_at FROM discovery_outcome_events WHERE entity_id = $1 AND kind <> 'outcome_corrected' ORDER BY occurred_at", [entityId])).rows.map((r) => ({ kind: String(r.kind), at: new Date(r.occurred_at as string) }));
  const sent = (await db.query("SELECT d.kind FROM autopilot_mock_sends s JOIN autopilot_drafts d ON d.tenant_id = s.tenant_id AND d.id = s.draft_id WHERE d.entity_id = $1", [entityId])).rows.map((r) => String(r.kind));
  const excluded = ((await db.query("SELECT 1 FROM autopilot_exclusions WHERE provider_entity_id = $1", [e.provider_entity_id])).rowCount ?? 0) > 0;
  return { id: String(e.id), name: String(e.name), category: (e.category as string | null) ?? null, providerId: String(e.provider_entity_id), facts: (t?.facts ?? []).filter((f) => f.usable !== false && f.topic !== "title"), emails: (t?.contacts ?? []).filter((c) => c.type === "email").map((c) => c.value.toLowerCase()), demand: t?.gap?.documentedDemand ?? [], events: evs, sentKinds: sent, excluded, dismissed: evs.length > 0 && evs[evs.length - 1]!.kind === "dismissed" };
}

export interface Composed { subject: string; body: string; evidence: { type: string; quote: string; url: string }[]; composer: string; costUsd: number }
export type Composer = (i: { kind: DraftKind; sender: string; ctx: Ctx }) => Composed;
const OPT_OUT = "If you would rather not hear from us, reply STOP and we will not contact you again.";
const q = (s: string) => `“${s.replace(/\s+/g, " ").slice(0, 220)}”`;
/** Deterministic template writer. It quotes what the business published, with the page, and never states or assumes a need. Labelled so nobody mistakes it for AI. */
export const templateComposer: Composer = ({ kind, sender, ctx }) => {
  const ev = ctx.facts.slice(0, 3).map((f) => ({ type: "own_website_quote", quote: f.quote.slice(0, 300), url: f.url }));
  const cite = ev.length ? `On your website it says ${q(ev[0]!.quote)} (${ev[0]!.url}).` : "";
  const hi = `Hello ${ctx.name} team,\n\n`; const sign = `\n\n${sender}\n\n${OPT_OUT}`;
  const lines: Record<DraftKind, [string, string]> = {
    introduction: [`A quick introduction from ${sender}`, `${hi}I am writing from ${sender}. ${cite} I am not assuming this applies to you; if a conversation would be useful, I would be glad to have one.${sign}`],
    partnership_inquiry: [`A possible partnership with ${sender}`, `${hi}I am writing from ${sender} to ask whether working together could make sense. ${cite} If it is not relevant, no reply is needed.${sign}`],
    follow_up: [`Following up from ${sender}`, `${hi}A short follow-up to my earlier note from ${sender}. If now is not a good time, that is completely fine.${sign}`],
    inbound_response: [`Thank you for your reply`, `${hi}Thank you for getting back to us. Tell us what would be most useful and we will follow up.${sign}`],
    appointment_request: [`Finding a time to talk`, `${hi}Thank you for your interest. Would you like to set up a time to talk? Reply with a few times that work for you.${sign}`],
    quote_request: [`Your quote`, `${hi}Thank you for asking about a quote. Send us the details of the work and we will prepare one.${sign}`],
    conversation_summary: ["", ""], handoff: ["", ""],
  };
  const [subject, body] = lines[kind]; return { subject, body, evidence: ev, composer: "template (no AI)", costUsd: 0 };
};

const FIRST_CONTACT: ReadonlySet<DraftKind> = new Set(["introduction", "partnership_inquiry"]);
const REPLY_NEEDS: Partial<Record<DraftKind, string[]>> = { inbound_response: ["response_received"], appointment_request: ["response_received", "quote_requested"], quote_request: ["response_received"] };
const basisOf = (kind: DraftKind, ctx: Ctx, extra: string) => createHash("sha256").update(JSON.stringify({ kind, facts: ctx.facts.slice(0, 3).map((f) => f.quote), events: ctx.events.length, sent: ctx.sentKinds.length, extra })).digest("hex");
export type PrepareResult = { state: "prepared"; draftId: string } | { state: "duplicate"; draftId: string } | { state: "blocked" | "skipped"; reason: string };

function internalDoc(kind: "conversation_summary" | "handoff", ctx: Ctx): { subject: string; body: string; evidence: Composed["evidence"] } {
  const when = (d: Date) => d.toISOString().slice(0, 10);
  const hist = ctx.events.length ? ctx.events.map((e) => `- ${when(e.at)}: ${e.kind.replace(/_/g, " ")}`).join("\n") : "- Nothing recorded yet.";
  const sent = ctx.sentKinds.length ? `Test-provider sends: ${ctx.sentKinds.join(", ")} (nothing reached the business).` : "Nothing was sent.";
  if (kind === "conversation_summary") return { subject: `Summary: ${ctx.name}`, body: `What is recorded for ${ctx.name}:\n${hist}\n${sent}\nThis lists only what was recorded; it does not describe anything that was said.`, evidence: [] };
  const facts = ctx.facts.slice(0, 5).map((f) => `- ${q(f.quote)} (${f.url})`).join("\n") || "- No usable findings.";
  return { subject: `Handoff: ${ctx.name}`, body: `Handoff for ${ctx.name}${ctx.category ? ` (${ctx.category})` : ""}.\nWhat their own pages say:\n${facts}\nRecorded so far:\n${hist}\n${sent}\nPermission to contact: ${ctx.emails.length ? `check each address before sending (${ctx.emails.join(", ")})` : "no email address found"}. Nothing here is a sign they need your service.`, evidence: ctx.facts.slice(0, 3).map((f) => ({ type: "own_website_quote", quote: f.quote.slice(0, 300), url: f.url })) };
}

/** Prepares ONE draft for a person to review, or records exactly why not. Every gate fails closed and every refusal is logged with its reason. */
export async function prepareDraft(db: SqlDb, i: { entityId: string; kind: DraftKind; actor: string; sender: string; now: Date; safeguards: Safeguards; composer?: Composer }): Promise<PrepareResult> {
  const s = await loadSettings(db);
  const refuse = async (state: "blocked" | "skipped", reason: string, ctx?: Ctx | null): Promise<PrepareResult> => { await logEvent(db, { control: "message_preparation", action: `prepare_${i.kind}`, outcome: state, reason, entityId: ctx?.id ?? i.entityId, actor: i.actor }); return { state, reason }; };
  if (!s.messagePreparation) return refuse("blocked", "Preparing drafts is switched off.");
  const ctx = await loadCtx(db, i.entityId); if (!ctx) return refuse("blocked", "That business was not found.");
  if (ctx.excluded) return refuse("blocked", `${ctx.name} is on your excluded list.`, ctx);
  if (ctx.dismissed) return refuse("blocked", `You marked ${ctx.name} as not relevant.`, ctx);
  const internal = i.kind === "conversation_summary" || i.kind === "handoff";
  if (!internal && (!ctx.category || !s.approvedCategories.includes(ctx.category))) return refuse("blocked", s.approvedCategories.length === 0 ? "No customer category is approved for automation yet." : `${ctx.category ?? "This business"} is not one of your approved categories.`, ctx);
  let recipient: string | null = null; let doc: { subject: string; body: string; evidence: Composed["evidence"]; composer?: string; costUsd?: number };
  if (internal) {
    if (i.kind === "conversation_summary" && ctx.events.length === 0 && ctx.sentKinds.length === 0) return refuse("skipped", "Nothing has been recorded for this business yet, so there is nothing to summarise.", ctx);
    doc = { ...internalDoc(i.kind as "conversation_summary" | "handoff", ctx), composer: "template (no AI)", costUsd: 0 };
  } else {
    const kind = i.kind;
    if (FIRST_CONTACT.has(kind) && ctx.facts.length === 0) return refuse("blocked", "There is no finished research with usable findings to base this on. Research the business first.", ctx);
    const need = REPLY_NEEDS[kind]; if (need && !ctx.events.some((e) => need.includes(e.kind))) return refuse("blocked", `This needs a recorded reply from the business first (${need.map((n) => n.replace(/_/g, " ")).join(" or ")}).`, ctx);
    if (kind === "follow_up") {
      if (!ctx.sentKinds.some((k) => FIRST_CONTACT.has(k as DraftKind)) && !ctx.events.some((e) => e.kind === "authorized_contact")) return refuse("blocked", "A follow-up needs an earlier introduction that was sent or recorded.", ctx);
      if (ctx.events.some((e) => e.kind === "response_received" || e.kind === "customer_acquired")) return refuse("skipped", "They already replied or became a customer, so no follow-up is needed.", ctx);
      if (ctx.sentKinds.includes("follow_up") || (await db.query("SELECT 1 FROM autopilot_drafts WHERE entity_id = $1 AND kind = 'follow_up' AND status IN ('prepared', 'approved', 'sent_mock')", [ctx.id])).rowCount) return refuse("skipped", "A follow-up already exists for this business; only one is allowed.", ctx);
    }
    if (ctx.emails.length === 0) return refuse("blocked", "No email address was found for this business. Nothing can be drafted without one.", ctx);
    const states = await Promise.all(ctx.emails.map(async (e) => [e, await i.safeguards.emailStatus(e)] as const));
    if (states.some(([, st]) => st === "suppressed")) return refuse("blocked", "An address for this business is on your do-not-contact list.", ctx);
    const ok = states.find(([, st]) => st === "permitted"); if (!ok) return refuse("blocked", "A public email address was found, but finding it is not permission to contact. No permission is recorded for it.", ctx);
    recipient = ok[0];
    doc = (i.composer ?? templateComposer)({ kind, sender: i.sender, ctx });
    if (FIRST_CONTACT.has(kind) && doc.evidence.length === 0) return refuse("blocked", "The draft has no evidence behind it, so it was not written.", ctx);
  }
  const basis = basisOf(i.kind, ctx, recipient ?? "");
  const dup = (await db.query("SELECT id FROM autopilot_drafts WHERE entity_id = $1 AND kind = $2 AND basis_hash = $3", [ctx.id, i.kind, basis])).rows[0];
  if (dup) return { state: "duplicate", draftId: String(dup.id) };
  if (!(await takeSlot(db, "draft", s.dailyDraftLimit, i.now))) return refuse("skipped", `Today's draft limit (${s.dailyDraftLimit}) is reached. It resets at midnight UTC.`, ctx);
  try {
    const r = await db.query(`INSERT INTO autopilot_drafts (tenant_id, entity_id, kind, recipient, subject, body, evidence, basis_hash, composer, cost_usd, prepared_by, prepared_at) VALUES (${TENANT}, $1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11) ON CONFLICT (tenant_id, entity_id, kind, basis_hash) DO NOTHING RETURNING id`,
      [ctx.id, i.kind, recipient, doc.subject.slice(0, 200) || i.kind, doc.body.slice(0, 6000), JSON.stringify(doc.evidence), basis, doc.composer ?? "template (no AI)", doc.costUsd ?? 0, i.actor, i.now.toISOString()]);
    if (!r.rows[0]) { await giveBack(db, "draft", i.now); return { state: "duplicate", draftId: String((await db.query("SELECT id FROM autopilot_drafts WHERE entity_id = $1 AND kind = $2 AND basis_hash = $3", [ctx.id, i.kind, basis])).rows[0]!.id) }; }
    const id = String(r.rows[0].id);
    await logEvent(db, { control: i.kind === "follow_up" ? "followup" : "message_preparation", action: `prepare_${i.kind}`, outcome: "performed", reason: internal ? `Prepared an internal ${i.kind.replace("_", " ")} for you.` : `Prepared a draft to ${ctx.name} for your review, using ${doc.evidence.length} quoted ${doc.evidence.length === 1 ? "finding" : "findings"}. Nothing was sent.`, entityId: ctx.id, draftId: id, actor: i.actor });
    return { state: "prepared", draftId: id };
  } catch (err) { await giveBack(db, "draft", i.now); throw err; }
}

/** A person's decision on a draft. Approval re-checks permission and suppression, so a draft whose permission has since gone cannot be approved. */
export async function decideDraft(db: SqlDb, draftId: string, decision: "approve" | "reject", actor: string, now: Date, safeguards: Safeguards): Promise<{ ok: boolean; reason?: string }> {
  const d = (await db.query("SELECT id, entity_id, kind, recipient, status FROM autopilot_drafts WHERE id = $1", [draftId])).rows[0];
  if (!d) return { ok: false, reason: "Draft not found." };
  if (d.status !== "prepared") return { ok: false, reason: `This draft is already ${String(d.status).replace("_", " ")}.` };
  const entityId = String(d.entity_id);
  if (decision === "reject") { await db.query("UPDATE autopilot_drafts SET status = 'rejected', decided_by = $2, decided_at = $3 WHERE id = $1", [draftId, actor, now.toISOString()]); await logEvent(db, { control: "message_preparation", action: "draft_rejected", outcome: "performed", reason: "You rejected this draft.", entityId, draftId, actor }); return { ok: true }; }
  if (d.recipient) {
    const st = await safeguards.emailStatus(String(d.recipient));
    if (st !== "permitted") { const reason = st === "suppressed" ? "This address is on your do-not-contact list now, so the draft was blocked." : "Permission to contact this address is no longer recorded, so the draft was blocked."; await db.query("UPDATE autopilot_drafts SET status = 'blocked', status_reason = $2 WHERE id = $1", [draftId, reason]); await logEvent(db, { control: "message_preparation", action: "approval_blocked", outcome: "blocked", reason, entityId, draftId, actor }); return { ok: false, reason }; }
  }
  await db.query("UPDATE autopilot_drafts SET status = 'approved', decided_by = $2, decided_at = $3 WHERE id = $1", [draftId, actor, now.toISOString()]);
  await logEvent(db, { control: "message_preparation", action: "draft_approved", outcome: "performed", reason: d.recipient ? "You approved this draft. It is not sent until sending is switched on and checked again." : "You approved this internal document.", entityId, draftId, actor });
  return { ok: true };
}

export interface MockProvider { readonly name: "mock"; readonly sent: { to: string; subject: string; body: string }[]; send(m: { to: string; subject: string; body: string }): Promise<{ ok: true }> }
export const createMockProvider = (): MockProvider => { const sent: MockProvider["sent"] = []; return { name: "mock", sent, async send(m) { sent.push(m); return { ok: true }; } }; };
export type ExecuteResult = { state: "sent_mock" | "already_sent" | "blocked" | "skipped" | "expired"; reason?: string };

/** Hands an APPROVED draft to the provider (mock only). Everything is checked again NOW: switch, approval age, exclusion, suppression, permission, daily limit. Safe to call twice: one send record per draft. */
export async function executeDraft(db: SqlDb, draftId: string, i: { actor: string; now: Date; provider: MockProvider; safeguards: Safeguards }): Promise<ExecuteResult> {
  const d = (await db.query("SELECT id, entity_id, kind, recipient, subject, body, status, decided_at FROM autopilot_drafts WHERE id = $1", [draftId])).rows[0];
  const log = (o: "performed" | "blocked" | "skipped", reason: string) => logEvent(db, { control: "communication", action: "send_approved_draft", outcome: o, reason, entityId: d ? String(d.entity_id) : null, draftId: d ? String(d.id) : null, actor: i.actor });
  if (!d) return { state: "blocked", reason: "Draft not found." };
  if (d.status === "sent_mock") return { state: "already_sent" };
  const s = await loadSettings(db);
  if (!s.communicationExecution) { await log("blocked", "Sending is switched off."); return { state: "blocked", reason: "Sending is switched off." }; }
  if (d.status !== "approved" || !d.recipient) { const r = "Only a draft you approved, addressed to someone, can be sent."; await log("blocked", r); return { state: "blocked", reason: r }; }
  if (i.now.getTime() - new Date(d.decided_at as string).getTime() > APPROVAL_VALID_DAYS * 86_400_000) { await db.query("UPDATE autopilot_drafts SET status = 'expired', status_reason = 'The approval is older than 7 days.' WHERE id = $1", [draftId]); await log("blocked", "Your approval is more than 7 days old, so it expired. Approve it again if you still want it sent."); return { state: "expired", reason: "The approval expired." }; }
  const ctx = await loadCtx(db, String(d.entity_id));
  const stop = async (reason: string): Promise<ExecuteResult> => { await db.query("UPDATE autopilot_drafts SET status = 'blocked', status_reason = $2 WHERE id = $1", [draftId, reason]); await log("blocked", reason); return { state: "blocked", reason }; };
  if (!ctx) return stop("The business no longer exists.");
  if (ctx.excluded) return stop(`${ctx.name} is on your excluded list.`);
  if (ctx.dismissed) return stop(`You marked ${ctx.name} as not relevant.`);
  const st = await i.safeguards.emailStatus(String(d.recipient));
  if (st === "suppressed") return stop("The address is on your do-not-contact list, so it was not sent.");
  if (st !== "permitted") return stop("Permission to contact this address is no longer recorded, so it was not sent.");
  if (!(await takeSlot(db, "send", s.dailySendLimit, i.now))) { const r = `Today's send limit (${s.dailySendLimit}) is reached. It stays approved and can be sent after midnight UTC.`; await log("skipped", r); return { state: "skipped", reason: r }; }
  const to = String(d.recipient); const toHash = createHash("sha256").update(to.toLowerCase()).digest("hex");
  const rec = await db.query(`INSERT INTO autopilot_mock_sends (tenant_id, draft_id, to_hash, at) VALUES (${TENANT}, $1, $2, $3) ON CONFLICT DO NOTHING RETURNING id`, [draftId, toHash, i.now.toISOString()]);
  if (!rec.rows[0]) { await giveBack(db, "send", i.now); return { state: "already_sent" }; }
  try { await i.provider.send({ to, subject: String(d.subject), body: String(d.body) }); } catch { return stop("The test provider failed; nothing was sent."); }
  await db.query("UPDATE autopilot_drafts SET status = 'sent_mock', status_reason = 'Handed to the labelled test provider. Nothing reached the business.' WHERE id = $1", [draftId]);
  await log("performed", "Handed this approved draft to the TEST provider. Nothing reached the business: live sending does not exist in this release.");
  return { state: "sent_mock" };
}

/** Prepares follow-ups for introductions handed to the (test) provider that have had no reply after the chosen days. Needs control 5 on; each result is still only a draft. */
export async function proposeFollowUps(db: SqlDb, i: { actor: string; sender: string; now: Date; safeguards: Safeguards }): Promise<{ considered: number; prepared: number; refused: number }> {
  const s = await loadSettings(db);
  if (!s.followupAutomation) { await logEvent(db, { control: "followup", action: "scan_followups", outcome: "blocked", reason: "Preparing follow-ups is switched off.", actor: i.actor }); return { considered: 0, prepared: 0, refused: 0 }; }
  const rows = (await db.query(`SELECT DISTINCT d.entity_id FROM autopilot_mock_sends m JOIN autopilot_drafts d ON d.tenant_id = m.tenant_id AND d.id = m.draft_id WHERE d.kind IN ('introduction', 'partnership_inquiry') AND m.at < $1::timestamptz - make_interval(days => $2)`, [i.now.toISOString(), s.followupAfterDays])).rows;
  let prepared = 0; let refused = 0;
  for (const r of rows) { const out = await prepareDraft(db, { entityId: String(r.entity_id), kind: "follow_up", actor: i.actor, sender: i.sender, now: i.now, safeguards: i.safeguards }); if (out.state === "prepared") prepared++; else if (out.state !== "duplicate") refused++; }
  return { considered: rows.length, prepared, refused };
}

/** Queues research (through the budget-reserving queue) for businesses in approved categories that have never been researched. Needs control 2 on. */
export async function runResearchAutomation(db: SqlDb, i: { actor: string; now: Date }): Promise<{ queued: number; skippedBudget: number; stoppedAtLimit: boolean }> {
  const s = await loadSettings(db);
  const stop = async (r: string) => { await logEvent(db, { control: "research", action: "auto_research", outcome: "blocked", reason: r, actor: i.actor }); return { queued: 0, skippedBudget: 0, stoppedAtLimit: false }; };
  if (!s.researchAutomation) return stop("Research automation is switched off.");
  if (s.approvedCategories.length === 0) return stop("No customer category is approved, so nothing was researched.");
  const rows = (await db.query(`SELECT e.id, e.name FROM discovered_entities e WHERE e.decision = 'accepted' AND e.category = ANY($1::text[])
      AND NOT EXISTS (SELECT 1 FROM discovery_research_tasks t WHERE t.entity_id = e.id) AND NOT EXISTS (SELECT 1 FROM autopilot_exclusions x WHERE x.provider_entity_id = e.provider_entity_id)
      AND NOT EXISTS (SELECT 1 FROM discovery_outcome_events o WHERE o.entity_id = e.id AND o.kind = 'dismissed') ORDER BY e.created_at LIMIT 50`, [s.approvedCategories])).rows;
  let queued = 0; let skippedBudget = 0; let limit = false;
  for (const r of rows) {
    if (!(await takeSlot(db, "research", s.dailyResearchLimit, i.now))) { limit = true; break; }
    const out = await enqueueResearch(db, String(r.id), researchVersionFor(i.now));
    if (out === "queued") { queued++; await logEvent(db, { control: "research", action: "auto_research", outcome: "performed", reason: `Queued research for ${r.name}: it is in an approved category and has not been researched.`, entityId: String(r.id), actor: i.actor }); }
    else { await giveBack(db, "research", i.now); if (out === "skipped_budget") { skippedBudget++; await logEvent(db, { control: "research", action: "auto_research", outcome: "skipped", reason: `Did not research ${r.name}: the spending limits have no room.`, entityId: String(r.id), actor: i.actor }); break; } }
  }
  if (limit) await logEvent(db, { control: "research", action: "auto_research", outcome: "skipped", reason: `Today's research limit (${s.dailyResearchLimit}) is reached.`, actor: i.actor });
  return { queued, skippedBudget, stoppedAtLimit: limit };
}
