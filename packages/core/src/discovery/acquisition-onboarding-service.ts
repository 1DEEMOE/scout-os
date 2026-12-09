import { sql } from "drizzle-orm";
import { businessProfiles, memoryRecords, organizations, type Tx } from "@wos/db";
import { recordAudit } from "../audit";
import { requireFeature } from "../billing/plans";
import { inOrg, MANAGERS, requireRole, STAFF } from "../org/access";
import {
  buildPlanReview, CUSTOM_INDUSTRY, EMPTY_ANSWERS, INDUSTRIES, LIMITS, normalizeAnswers, OBJECTIVES, PLACED_AREAS, RADIUS_CHOICES,
  reviewedStrategyFrom, capabilitiesFor, type CapabilityRow, type OnboardingAnswers, type PlanReview,
} from "./acquisition-onboarding";
import type { AcquisitionStrategy } from "./strategy-engine";
import type { SqlDb } from "./persist";

/**
 * Acquisition onboarding service. Stores the owner's draft answers and the OWNER-REVIEWED strategy in memory_records (no schema change),
 * under two org-level records. It reads the existing business profile and workspace name to prefill, and writes to neither. It never touches
 * autopilot settings, communication permissions, suppression, budgets or schedules, and it never starts a scan: those are separate decisions.
 * Activation events are audit entries with counts and step names only, never the customer's text, and nothing leaves the database.
 */
const DRAFT_REF = "acquisition-setup:draft:v1";
const PLAN_REF = "acquisition-setup:plan:v1";
type User = { actorUserId: string; orgId: string };
const dbOf = (tx: Tx): SqlDb => (tx as unknown as { raw: SqlDb }).raw;

interface DraftRecord { v: 1; step: number; answers: OnboardingAnswers; updatedAt: string; updatedBy: string }
/** The stored plan is the owner's reviewed answers (a record holds at most 2,000 characters). The strategy is re-derived from them by the same deterministic engine; categoryIds detect an engine change. */
interface PlanRecord { v: 1; answers: OnboardingAnswers; activatedAt: string; activatedBy: string; industryId: string; categoryIds: string[] }
function planView(p: PlanRecord): { strategy: AcquisitionStrategy | null; stale: boolean } {
  const r = reviewedStrategyFrom(buildPlanReview(p.answers), p.activatedBy);
  if (!r.ok) return { strategy: null, stale: true };
  return { strategy: r.strategy, stale: r.strategy.categories.map((c) => c.categoryId).join(",") !== p.categoryIds.join(",") };
}

/** Confirmed means the stored reviewed plan was made from exactly these answers. Any later edit makes it unconfirmed again. */
const sameAnswers = (a: unknown, b: unknown): boolean => JSON.stringify(normalizeAnswers(a)) === JSON.stringify(normalizeAnswers(b));

/** Serializes setup writes per workspace. memory_records has no unique key, so without this two devices saving at once left duplicate records and let two first activations both succeed. */
async function lockSetup(tx: Tx, tenantId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`acquisition-setup:${tenantId}`}, 0))`);
}

async function readJson<T extends { v: 1 }>(tx: Tx, ref: string): Promise<T | null> {
  const [row] = await tx.select({ content: memoryRecords.content }).from(memoryRecords).where(sql`${memoryRecords.layer} = 'org' AND ${memoryRecords.scopeRef} = ${ref}`).orderBy(sql`${memoryRecords.createdAt} DESC`).limit(1);
  if (!row) return null;
  try { const p = JSON.parse(row.content) as T; return p && p.v === 1 ? p : null; } catch { return null; }
}
async function writeJson(tx: Tx, tenantId: string, ref: string, value: unknown, userId: string): Promise<void> {
  await tx.delete(memoryRecords).where(sql`${memoryRecords.tenantId} = ${tenantId} AND ${memoryRecords.layer} = 'org' AND ${memoryRecords.scopeRef} = ${ref}`);
  await tx.insert(memoryRecords).values({ tenantId, layer: "org", scopeRef: ref, content: JSON.stringify(value), trust: "user", createdByUser: userId });
}

export interface Milestone { id: string; label: string; done: boolean | null; plain: string }
export interface AcquisitionSetupView {
  /** True when this workspace already has a reviewed plan, a profile or scans: the person is refining, not starting. */
  existing: { plan: boolean; profile: boolean; scans: boolean };
  step: number; answers: OnboardingAnswers; review: PlanReview;
  plan: { industryId: string; activatedAt: string; looksFor: string[]; area: string | null; needsReview: boolean } | null;
  prefill: { businessName: string; industry: string | null; services: string | null; website: string | null };
  milestones: Milestone[];
  choices: { industries: { id: string; label: string; support: "strategy" | "custom" }[]; objectives: { id: string; label: string }[]; radius: readonly number[]; areas: readonly { label: string; city: string; state: string }[]; limits: typeof LIMITS };
  /** Always the same words: onboarding never turns contact on. */
  contactNote: string;
}
export const CONTACT_NOTE = "Setting up your plan does not allow anyone to be contacted. Permission to contact is recorded separately, one business at a time, and sending is test-only in this release.";

/** The scan, research, draft and result tables ship in separate migrations. Where one is not installed the milestone is "not recorded", never a guess and never a crash. */
async function tableExists(q: SqlDb, name: string): Promise<boolean> {
  return ((await q.query("SELECT to_regclass($1) IS NOT NULL AS ok", [`public.${name}`])).rows[0] as { ok: boolean }).ok;
}
async function countIf(q: SqlDb, table: string, where = ""): Promise<number | null> {
  if (!(await tableExists(q, table))) return null;
  return Number(((await q.query(`SELECT count(*) AS n FROM ${table}${where ? ` WHERE ${where}` : ""}`)).rows[0] as { n: number | string }).n);
}
const RADAR_ACTIONS = "'saved','dismissed','monitoring','research_requested'";

async function milestonesFor(tx: Tx, draft: DraftRecord | null, plan: PlanRecord | null): Promise<Milestone[]> {
  const q = dbOf(tx);
  const scans = await countIf(q, "discovery_scans", "status IN ('succeeded','partial')");
  const research = await countIf(q, "discovery_research_tasks", "status = 'done'");
  const drafts = await countIf(q, "autopilot_drafts", "status IN ('approved','sent_mock')");
  const outcomes = await countIf(q, "discovery_outcome_events", `kind NOT IN (${RADAR_ACTIONS})`);
  const reviewed = await countIf(q, "discovery_outcome_events", `kind IN (${RADAR_ACTIONS})`);
  const complete = !!draft && buildPlanReview(draft.answers).clarifications.required.length === 0;
  const m = (id: string, label: string, n: number | null, yes: string, no: string): Milestone => ({ id, label, done: n === null ? null : n > 0, plain: n === null ? "Not recorded in this workspace's database." : n > 0 ? yes : no });
  return [
    { id: "profile", label: "Business described", done: complete || !!plan, plain: "Your business, place and goals are saved." },
    { id: "strategy", label: "Plan reviewed", done: !!plan, plain: "You reviewed and confirmed the plan." },
    m("discovery", "A scan has run", scans, "A scan has finished in this workspace.", "No scan has run yet."),
    m("opportunity", "First business reviewed", reviewed, "You have acted on a business.", "You have not acted on a business yet."),
    m("research", "A research record exists", research, "At least one business has finished research.", "No research has finished yet."),
    m("workflow", "A reviewed message exists", drafts, "A draft you approved exists. Sending is test-only.", "No draft has been approved yet."),
    m("outcome", "A result has been recorded", outcomes, "A result you recorded exists.", "No result has been recorded yet."),
  ];
}

export async function getAcquisitionSetup(input: User): Promise<AcquisitionSetupView> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "scout.onboarding.read");
    await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, "scout.onboarding.read");
    const draft = await readJson<DraftRecord>(tx, DRAFT_REF);
    const plan = await readJson<PlanRecord>(tx, PLAN_REF);
    const [org] = await tx.select({ name: organizations.name }).from(organizations).limit(1);
    const [bp] = await tx.select({ vertical: businessProfiles.vertical, services: businessProfiles.services, website: businessProfiles.website }).from(businessProfiles).limit(1);
    const scanCount = (await countIf(dbOf(tx), "discovery_scans")) ?? 0;
    const prefill = { businessName: org?.name ?? "", industry: bp?.vertical ?? null, services: bp?.services?.length ? bp.services.join(", ") : null, website: bp?.website ?? null };
    // Saved answers win; otherwise the existing workspace information fills in what the person already told Nodwright.
    const seed: OnboardingAnswers = draft?.answers ?? plan?.answers ?? { ...EMPTY_ANSWERS, businessName: normalizeAnswers({ businessName: prefill.businessName }).businessName, services: normalizeAnswers({ services: prefill.services }).services, website: normalizeAnswers({ website: prefill.website }).website };
    const review = buildPlanReview(seed, { confirmed: !!plan && sameAnswers(seed, plan.answers) });
    return {
      existing: { plan: !!plan, profile: !!bp, scans: scanCount > 0 },
      step: Math.min(Math.max(draft?.step ?? 0, 0), 4), answers: seed, review,
      plan: plan ? ((): AcquisitionSetupView["plan"] => { const pv = planView(plan); return { industryId: plan.industryId, activatedAt: plan.activatedAt, looksFor: (pv.strategy?.categories ?? []).filter((c) => c.enabled || c.status === "needs_taxonomy").map((c) => c.label), area: pv.strategy?.territory ? `${pv.strategy.territory.radiusMiles} miles around ${plan.answers.area.city || plan.answers.area.zip || "your area"}` : null, needsReview: pv.stale }; })() : null,
      prefill, milestones: await milestonesFor(tx, draft, plan),
      choices: { industries: [...INDUSTRIES, CUSTOM_INDUSTRY].map((i) => ({ id: i.id, label: i.label, support: i.packId ? "strategy" as const : "custom" as const })), objectives: OBJECTIVES.map((o) => ({ id: o.id, label: o.label })), radius: RADIUS_CHOICES, areas: PLACED_AREAS, limits: LIMITS },
      contactNote: CONTACT_NOTE,
    };
  });
}

/** Pure preview: nothing is stored. */
export async function previewAcquisitionPlan(input: User & { answers: unknown }): Promise<PlanReview> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "scout.onboarding.preview");
    await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, "scout.onboarding.preview");
    const stored = await readJson<PlanRecord>(tx, PLAN_REF);
    return buildPlanReview(input.answers, { confirmed: !!stored && sameAnswers(input.answers, stored.answers) });
  });
}

/** Saves the draft so setup can be resumed on any device. Draft only: it never changes the reviewed plan. */
export async function saveAcquisitionDraft(input: User & { answers: unknown; step: number }): Promise<{ saved: true; step: number }> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "scout.onboarding.save");
    await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, "scout.onboarding.save");
    await lockSetup(tx, input.orgId);
    const step = Number.isInteger(input.step) ? Math.min(Math.max(input.step, 0), 4) : 0;
    const answers = normalizeAnswers(input.answers);
    const prev = await readJson<DraftRecord>(tx, DRAFT_REF);
    await writeJson(tx, input.orgId, DRAFT_REF, { v: 1, step, answers, updatedAt: new Date().toISOString(), updatedBy: input.actorUserId } satisfies DraftRecord, input.actorUserId);
    if (!prev) await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "acquisition.onboarding.started", tier: 1, outcome: "success", metadata: { step } });
    else if (prev.step !== step) await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "acquisition.onboarding.step", tier: 1, outcome: "success", metadata: { step } });
    return { saved: true, step };
  });
}

export type ActivateResult = { ok: true; looksFor: string[] } | { ok: false; needsConfirmation: true; message: string } | { ok: false; errors: string[] };
/** Records the owner-reviewed plan. Replacing an existing reviewed plan needs an explicit confirmation. Never starts a scan or enables contact. */
export async function activateAcquisitionPlan(input: User & { answers: unknown; confirmReplace?: boolean }): Promise<ActivateResult> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "scout.onboarding.activate");
    await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, "scout.onboarding.activate");
    await lockSetup(tx, input.orgId);
    const answers = normalizeAnswers(input.answers);
    const review = buildPlanReview(answers);
    const reviewed = reviewedStrategyFrom(review, input.actorUserId);
    if (!reviewed.ok) {
      await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "acquisition.onboarding.activate", tier: 1, outcome: "error", metadata: { blockers: reviewed.errors.length } });
      return { ok: false, errors: reviewed.errors };
    }
    const prev = await readJson<PlanRecord>(tx, PLAN_REF);
    if (prev && !input.confirmReplace) return { ok: false, needsConfirmation: true, message: "You already have a reviewed plan. Saving replaces it. Your businesses, results, settings and permissions are not changed." };
    await writeJson(tx, input.orgId, PLAN_REF, { v: 1, answers, activatedAt: new Date().toISOString(), activatedBy: input.actorUserId, industryId: review.industry.id, categoryIds: reviewed.strategy.categories.map((c) => c.categoryId) } satisfies PlanRecord, input.actorUserId);
    await writeJson(tx, input.orgId, DRAFT_REF, { v: 1, step: 4, answers, updatedAt: new Date().toISOString(), updatedBy: input.actorUserId } satisfies DraftRecord, input.actorUserId);
    await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "acquisition.onboarding.completed", tier: 1, outcome: "success", metadata: { industry: review.industry.id, support: review.industry.support, objectives: answers.objectives.length, replaced: !!prev } });
    return { ok: true, looksFor: review.targets.filter((t) => t.state !== "switched_off" && t.state !== "not_available").map((t) => t.label) };
  });
}

export { capabilitiesFor };
export type { CapabilityRow };

/** Shared with the Client Search Engine service: it reads the owner-reviewed plan and stores the owner's services confirmation next to it. */
export { readJson as readSetupJson, writeJson as writeSetupJson, lockSetup, PLAN_REF };
export type { PlanRecord };
