import { createHash, randomUUID } from "node:crypto";
import { memoryRecords, type Tx } from "@wos/db";
import { sql } from "drizzle-orm";
import { recordAudit } from "../audit";
import { requireFeature } from "../billing/plans";
import { AppError } from "../errors";
import { inOrg, MANAGERS, requireRole, STAFF } from "../org/access";
import { getFindView, runClientSearch } from "./service";
import { listQuoteRequestsForOrg } from "./quote-capture";
import { SOURCE_REGISTRY } from "./sources";

/**
 * Executable acquisition plans (Ascension Wave 1). A confirmed profile becomes a versioned, inspectable, approvable and cancellable plan.
 * Approval is by an owner or admin and is the only thing that lets a plan run. A plan can only ever run on sources that are usable:
 * today that is practice (synthetic) data and the workspace's own practice quote requests. Live sources stay blocked until separately authorized,
 * hosted scheduling is OFF, and nothing here contacts anyone. Level reached: 2 (preparation) with owner-approved manual runs.
 */
export const PLAN_AUTONOMY = { level: 2, hostedScheduling: "off", liveSending: "unavailable" } as const;
const REF = "acqplan:";
const MAX_RUNS_KEPT = 30;
export type PlanState = "draft" | "active" | "paused" | "cancelled" | "expired" | "superseded";
export interface PlanSource { id: string; label: string; use: "practice_only" | "blocked"; reason: string }
export interface PlanRun { id: string; at: string; slot: string | null; mode: "practice"; outcome: "completed" | "blocked"; note: string; found: { requesting: number; commercial: number; emerging: number; potential: number; partner: number }; firstPartyRequests: number }
export interface AcquisitionPlan {
  v: 1; id: string; version: number; supersedes: string | null; state: PlanState; createdAt: string; createdBy: string; expiresAt: string;
  profile: { hash: string; businessName: string; services: string[]; summary: string };
  strategies: { model: string; channel: string; requiredSource: string; status: "practice_ready" | "blocked"; prerequisite: string }[];
  sources: PlanSource[];
  schedule: { frequency: "manual"; hosted: "off"; note: string; lastRunAt: string | null; nextRunAt: null };
  research: { allowed: boolean; boundaries: string[] };
  budget: { maxRunsPerWeek: number; maxResultsPerRun: number; maxRequestsPerRun: number };
  permissions: string[]; eligibility: string[]; humanApproval: { required: true; for: string[] };
  /** `policy` is the digest of the plan's policy semantics at the moment of approval (see policyDigest). A run needs it to match the CURRENT policy, so an approval can never authorize permissions it did not cover. */
  approval: { status: "pending" | "approved" | "revoked"; by: string | null; at: string | null; policy: string | null };
  retry: { maxAttempts: number; backoff: string }; cancelWhen: string[]; measurement: string[];
  runs: PlanRun[];
}
type User = { actorUserId: string; orgId: string };

/** The `memory_records` content column holds at most 2000 characters, so only the plan's changing facts are stored (a "core"); the fixed policy sections are rebuilt from code on read and each run is its own small record. */
type Core = Pick<AcquisitionPlan, "v" | "id" | "version" | "supersedes" | "state" | "createdAt" | "createdBy" | "expiresAt" | "profile" | "approval"> & { lastRunAt: string | null };
const RUN_REF = "acqrun:";
const parseJson = <T,>(s: string): T | null => { try { return JSON.parse(s) as T; } catch { return null; } };
function hydrate(c: Core, runs: PlanRun[]): AcquisitionPlan {
  const base = specFor(c.profile);
  return { ...base, ...c, schedule: { ...base.schedule, lastRunAt: c.lastRunAt }, runs: runs.sort((a, b) => b.at.localeCompare(a.at)).slice(0, MAX_RUNS_KEPT) };
}
async function listTx(tx: Tx): Promise<AcquisitionPlan[]> {
  const rows = await tx.select({ ref: memoryRecords.scopeRef, content: memoryRecords.content }).from(memoryRecords).where(sql`${memoryRecords.layer} = 'org' AND (${memoryRecords.scopeRef} LIKE ${REF + "%"} OR ${memoryRecords.scopeRef} LIKE ${RUN_REF + "%"})`);
  const runs = new Map<string, PlanRun[]>();
  for (const r of rows) if (r.ref.startsWith(RUN_REF)) { const run = parseJson<PlanRun & { planId: string }>(r.content); if (run) runs.set(run.planId, [...(runs.get(run.planId) ?? []), run]); }
  return rows.filter((r) => r.ref.startsWith(REF)).map((r) => parseJson<Core>(r.content)).filter((c): c is Core => !!c && c.v === 1)
    .map((c) => hydrate(c, runs.get(c.id) ?? [])).sort((a, b) => b.version - a.version);
}
async function save(tx: Tx, orgId: string, p: AcquisitionPlan, userId: string) {
  const core: Core = { v: 1, id: p.id, version: p.version, supersedes: p.supersedes, state: p.state, createdAt: p.createdAt, createdBy: p.createdBy, expiresAt: p.expiresAt, profile: p.profile, approval: p.approval, lastRunAt: p.schedule.lastRunAt };
  await tx.delete(memoryRecords).where(sql`${memoryRecords.tenantId} = ${orgId} AND ${memoryRecords.layer} = 'org' AND ${memoryRecords.scopeRef} = ${REF + p.id}`);
  await tx.insert(memoryRecords).values({ tenantId: orgId, layer: "org", scopeRef: REF + p.id, content: JSON.stringify(core), trust: "user", createdByUser: userId });
}
async function saveRun(tx: Tx, orgId: string, planId: string, run: PlanRun, userId: string) {
  await tx.insert(memoryRecords).values({ tenantId: orgId, layer: "org", scopeRef: `${RUN_REF}${planId}:${run.id}`, content: JSON.stringify({ ...run, planId }), trust: "user", createdByUser: userId });
}
const expired = (p: AcquisitionPlan, now: Date) => Date.parse(p.expiresAt) <= now.getTime();
const effective = (p: AcquisitionPlan, now = new Date()): PlanState => (p.state === "active" || p.state === "paused" || p.state === "draft") && expired(p, now) ? "expired" : p.state;
const withState = (p: AcquisitionPlan, now = new Date()): AcquisitionPlan => ({ ...p, state: effective(p, now) });

/** The fixed policy of a plan: what it may use, when it stops, what needs a person. Rebuilt from code and the live source registry on every read, so a source disabled later is shown as blocked at once. */
function specFor(profile: AcquisitionPlan["profile"]): Omit<AcquisitionPlan, "id" | "version" | "supersedes" | "state" | "createdAt" | "createdBy" | "expiresAt" | "approval" | "runs"> {
  const sources: PlanSource[] = SOURCE_REGISTRY.map((s) =>
    s.id.startsWith("fixture_") ? { id: s.id, label: s.label, use: "practice_only" as const, reason: "Synthetic demonstration data. Never counted as real demand." }
    : { id: s.id, label: s.label, use: "blocked" as const, reason: s.status === "enabled" ? "Enabled but not approved for this plan yet." : `Not usable: ${s.status.replace(/_/g, " ")}.` });
  return {
    v: 1, profile,
    strategies: [
      { model: "Customers asking you directly (first-party requests)", channel: "Your own quote requests", requiredSource: "fixture_first_party", status: "practice_ready", prerequisite: "Real customer collection needs separate approval; today only practice requests exist." },
      { model: "Public contracts and procurement", channel: "SAM.gov", requiredSource: "sam_gov", status: "blocked", prerequisite: "Owner's own SAM.gov key and permission to retrieve live records." },
      { model: "Nearby businesses that may need you (strategic)", channel: "Business registries", requiredSource: "overture_places", status: "blocked", prerequisite: "Terms-of-use review of the data source." },
    ],
    sources,
    schedule: { frequency: "manual", hosted: "off", note: "Runs only when you press Run. Background monitoring is off until a hosted worker is separately authorized.", lastRunAt: null, nextRunAt: null },
    research: { allowed: false, boundaries: ["Off in this plan version", "Would only use approved sources, after the do-not-contact check passes, within request and size budgets"] },
    budget: { maxRunsPerWeek: 7, maxResultsPerRun: 50, maxRequestsPerRun: 60 },
    permissions: ["Read your confirmed profile and services", "Search practice data and your own practice requests", "Save results to this plan's run history"],
    eligibility: ["Matches a confirmed service", "Inside your confirmed territory", "Not on a do-not-contact list", "Practice data is never treated as real demand"],
    humanApproval: { required: true, for: ["Approving this plan", "Every message draft before anything is sent", "Any live source", "Any change to the plan"] },
    retry: { maxAttempts: 3, backoff: "Wait for the next manual run; no automatic retries without a worker" },
    cancelWhen: ["You cancel it", "It expires", "Your profile or services change (a new version is drafted)", "A source is disabled"],
    measurement: ["Results found per run, by kind", "Practice requests received", "Saved to CRM", "Quotes, bookings and finished jobs from those (kept separate from practice counts)"],
  };
}

/** Draft a new plan version from the confirmed profile. Needs a confirmed plan and services. Never starts anything. */
export async function draftAcquisitionPlan(input: User & { now?: Date }): Promise<AcquisitionPlan> {
  const now = input.now ?? new Date();
  const find = await getFindView(input);
  if (!find.hasPlan || !find.confirmation || find.confirmationStale || !find.profile?.ready) throw new AppError("VALIDATION", "Confirm your plan and services first. A plan is built only from what you confirmed.");
  const hash = createHash("sha256").update(JSON.stringify([find.businessName, find.confirmation, find.profile.summary])).digest("hex").slice(0, 16);
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "acquisition.plan.draft");
    await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, "acquisition.plan.draft");
    const all = await listTx(tx);
    const prev = all.find((p) => p.state !== "superseded" && p.state !== "cancelled");
    const plan: AcquisitionPlan = { ...specFor({ hash, businessName: find.businessName, services: find.confirmation!.services.slice(0, 8), summary: find.profile!.summary.slice(0, 240) }), id: randomUUID(), version: (all[0]?.version ?? 0) + 1, supersedes: prev?.id ?? null, state: "draft", createdAt: now.toISOString(), createdBy: input.actorUserId, expiresAt: new Date(now.getTime() + 90 * 86_400_000).toISOString(), approval: { status: "pending", by: null, at: null, policy: null }, runs: [] };
    if (prev) await save(tx, input.orgId, { ...prev, state: "superseded" }, input.actorUserId);
    await save(tx, input.orgId, plan, input.actorUserId);
    await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "acquisition.plan.draft", target: `acqplan:${plan.id}`, tier: 1, outcome: "success", metadata: { version: plan.version } });
    return plan;
  });
}

async function change(input: User & { planId: string; action: string; now?: Date; roles: typeof MANAGERS | typeof STAFF }, fn: (p: AcquisitionPlan, now: Date) => AcquisitionPlan | { error: string }, after?: (tx: Tx) => Promise<void>): Promise<AcquisitionPlan> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, input.roles, input.action);
    await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, input.action);
    const p = (await listTx(tx)).find((x) => x.id === input.planId);
    if (!p) throw new AppError("NOT_FOUND", "Plan not found.");
    const now = input.now ?? new Date();
    const r = fn(withState(p, now), now);
    if ("error" in r) throw new AppError("VALIDATION", r.error);
    await save(tx, input.orgId, r, input.actorUserId);
    if (after) await after(tx);
    await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: input.action, target: `acqplan:${p.id}`, tier: 1, outcome: "success", metadata: { version: p.version } });
    return r;
  });
}
export const approveAcquisitionPlan = (i: User & { planId: string }) => change({ ...i, action: "acquisition.plan.approve", roles: MANAGERS }, (p, now) => p.state !== "draft" ? { error: "Only a draft plan can be approved." } : { ...p, state: "active", approval: { status: "approved", by: i.actorUserId, at: now.toISOString(), policy: policyDigest(p) } });
export const pauseAcquisitionPlan = (i: User & { planId: string }) => change({ ...i, action: "acquisition.plan.pause", roles: MANAGERS }, (p) => p.state !== "active" ? { error: "Only an active plan can be paused." } : { ...p, state: "paused" });
export const resumeAcquisitionPlan = (i: User & { planId: string }) => change({ ...i, action: "acquisition.plan.resume", roles: MANAGERS }, (p) => p.state !== "paused" ? { error: "Only a paused plan can be resumed." } : { ...p, state: "active" });
export const cancelAcquisitionPlan = (i: User & { planId: string }) => change({ ...i, action: "acquisition.plan.cancel", roles: MANAGERS }, (p) => p.state === "cancelled" || p.state === "superseded" ? { error: "This plan is already closed." } : { ...p, state: "cancelled", approval: { ...p.approval, status: "revoked" } });

/** Bump when the MEANING of any policy field changes in code; every earlier approval then stops authorizing runs until the owner approves a new version. */
export const POLICY_VERSION = 1;
/** Digest of everything an approval grants: the autonomy ceiling, which sources may be used and how, strategies' source/status, schedule, research, budget, permissions, eligibility, human-approval points, retry, and stop conditions. Excludes labels and the profile (a profile change drafts a new version anyway). */
export function policyDigest(p: Pick<AcquisitionPlan, "sources" | "strategies" | "schedule" | "research" | "budget" | "permissions" | "eligibility" | "humanApproval" | "retry" | "cancelWhen">): string {
  const canon = { v: POLICY_VERSION, autonomy: PLAN_AUTONOMY, sources: p.sources.map((s) => [s.id, s.use]), strategies: p.strategies.map((s) => [s.requiredSource, s.status]), schedule: [p.schedule.frequency, p.schedule.hosted], research: p.research, budget: p.budget, permissions: p.permissions, eligibility: p.eligibility, humanApproval: p.humanApproval, retry: p.retry, cancelWhen: p.cancelWhen };
  return createHash("sha256").update(JSON.stringify(canon)).digest("hex").slice(0, 32);
}
/** Independent of the stored approval: this release can only ever run practice data. Any source that is not synthetic practice data, any live-sending or hosted-scheduling capability, or any research permission stops the run. */
export function assertPracticeOnly(p: AcquisitionPlan): void {
  const live = p.sources.filter((s) => s.use === "practice_only" && !s.id.startsWith("fixture_"));
  if (live.length || PLAN_AUTONOMY.liveSending !== "unavailable" || PLAN_AUTONOMY.hostedScheduling !== "off" || p.schedule.hosted !== "off" || p.research.allowed) throw new AppError("VALIDATION", "This release runs practice data only; this plan asks for more and cannot run.");
}

/** Run an approved, active plan once, now. Practice data only. Idempotent per slot; bounded per week; blocked when nothing usable. */
export async function runAcquisitionPlan(input: User & { planId: string; slot?: string; now?: Date }): Promise<{ plan: AcquisitionPlan; run: PlanRun }> {
  const now = input.now ?? new Date();
  const prior = await getAcquisitionPlans({ actorUserId: input.actorUserId, orgId: input.orgId, now });
  const p0 = prior.find((p) => p.id === input.planId);
  if (!p0) throw new AppError("NOT_FOUND", "Plan not found.");
  if (input.slot) { const dup = p0.runs.find((r) => r.slot === input.slot); if (dup) return { plan: p0, run: dup }; }
  if (p0.state !== "active" || p0.approval.status !== "approved") throw new AppError("VALIDATION", `This plan cannot run: it is ${p0.state === "draft" ? "waiting for your approval" : p0.state}.`);
  assertPracticeOnly(p0);
  if (p0.approval.policy !== policyDigest(p0)) throw new AppError("VALIDATION", "This plan's permissions changed since you approved it (or it was approved before approvals were tied to its permissions). Draft a new version and approve it again.");
  const weekAgo = now.getTime() - 7 * 86_400_000;
  if (p0.runs.filter((r) => Date.parse(r.at) > weekAgo).length >= p0.budget.maxRunsPerWeek) throw new AppError("VALIDATION", "This plan has used its runs for the week.");
  const usable = p0.sources.filter((s) => s.use === "practice_only");
  let run: PlanRun;
  if (usable.length === 0) run = { id: randomUUID(), at: now.toISOString(), slot: input.slot ?? null, mode: "practice", outcome: "blocked", note: "No usable source in this plan.", found: { requesting: 0, commercial: 0, emerging: 0, potential: 0, partner: 0 }, firstPartyRequests: 0 };
  else {
    const out = await runClientSearch({ actorUserId: input.actorUserId, orgId: input.orgId, demonstration: true, now: now.toISOString() });
    const c = out.counts;
    const fp = (await listQuoteRequestsForOrg(input)).filter((q) => q.verification.status === "verified").length;
    run = { id: randomUUID(), at: now.toISOString(), slot: input.slot ?? null, mode: "practice", outcome: "completed", note: "Practice run on synthetic data and your own practice requests. Nothing was sent to anyone.", found: { requesting: c.requesting_customer, commercial: c.active_commercial, emerging: c.emerging_demand, potential: c.potential_customer, partner: c.referral_partner }, firstPartyRequests: fp };
  }
  const plan = await change({ ...input, now, action: "acquisition.plan.run", roles: STAFF }, (p) => ({ ...p, schedule: { ...p.schedule, lastRunAt: run.at } }), async (tx) => saveRun(tx, input.orgId, input.planId, run, input.actorUserId));
  return { plan: { ...plan, runs: [run, ...plan.runs] }, run };
}

export async function getAcquisitionPlans(input: User & { now?: Date }): Promise<AcquisitionPlan[]> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "acquisition.plan.read");
    await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, "acquisition.plan.read");
    return (await listTx(tx)).map((p) => withState(p, input.now ?? new Date()));
  });
}
