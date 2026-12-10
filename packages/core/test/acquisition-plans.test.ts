import { sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { assertPracticeOnly, policyDigest } from "../src/demand/acquisition-plans";
import { closePool, memoryRecords, withTenant } from "@wos/db";
import {
  activateAcquisitionPlan, approveAcquisitionPlan, cancelAcquisitionPlan, confirmServices, createOrg, draftAcquisitionPlan, getAcquisitionPlans, inviteMember, pauseAcquisitionPlan,
  recordPracticeQuoteRequest, resumeAcquisitionPlan, runAcquisitionPlan, stopBoss, verifyQuoteRequest, writePackId, type OnboardingAnswers,
} from "../src/index";
import { resetDb, seedUser } from "../../db/test/helpers";

afterAll(async () => { await stopBoss(); await closePool(); });
const answers: OnboardingAnswers = {
  businessName: "Ascend Auto Glass", description: "Mobile auto glass company: windshield repair and replacement.", services: "windshield replacement", website: "",
  area: { mode: "radius", city: "Atlanta", state: "GA", radiusMiles: 25 }, idealCustomers: "vehicle owners", objectives: ["new_customers"], exclusions: "",
};
let orgId = "";
beforeEach(async () => {
  await resetDb();
  for (const u of ["owner", "member", "outsider"]) await seedUser(u, `${u}@example.test`);
  orgId = (await createOrg({ actorUserId: "owner", name: "Ascend Auto Glass" })).orgId;
  await inviteMember({ actorUserId: "owner", orgId, email: "member@example.test", role: "member" });
  await withTenant(orgId, (tx) => writePackId(tx, orgId, "auto_glass", "owner"));
});
const confirmed = async () => { await activateAcquisitionPlan({ actorUserId: "owner", orgId, answers }); await confirmServices({ actorUserId: "owner", orgId, services: { services: ["windshield replacement"], customerTypes: ["consumer", "commercial", "fleet"] } as never }); };

describe("executable acquisition plans", () => {
  it("cannot be drafted before the profile and services are confirmed", async () => {
    await expect(draftAcquisitionPlan({ actorUserId: "owner", orgId })).rejects.toMatchObject({ code: "VALIDATION" });
  });
  it("a draft is inspectable, blocks live sources, schedules nothing, and cannot run until an owner approves it", async () => {
    await confirmed();
    const d = await draftAcquisitionPlan({ actorUserId: "member", orgId });
    expect(d.state).toBe("draft"); expect(d.version).toBe(1); expect(d.approval.status).toBe("pending");
    expect(d.schedule).toMatchObject({ frequency: "manual", hosted: "off", nextRunAt: null });
    expect(d.sources.find((s) => s.id === "sam_gov")?.use).toBe("blocked");
    expect(d.sources.filter((s) => s.use === "practice_only").every((s) => s.id.startsWith("fixture_"))).toBe(true);
    expect(d.humanApproval.required).toBe(true);
    await expect(runAcquisitionPlan({ actorUserId: "member", orgId, planId: d.id })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(approveAcquisitionPlan({ actorUserId: "member", orgId, planId: d.id })).rejects.toBeTruthy(); // members cannot approve
    await expect(approveAcquisitionPlan({ actorUserId: "outsider", orgId, planId: d.id })).rejects.toBeTruthy();
  });
  it("runs once approved: practice only, idempotent per slot, counts first-party requests, bounded per week", async () => {
    await confirmed();
    const { id } = await recordPracticeQuoteRequest({ actorUserId: "member", orgId, customerName: "Pat (practice)", customerEmail: "pat@example.test", answers: { glass_service: "windshield", vehicle_year: 2019, vehicle_make: "Honda", vehicle_model: "Accord", adas_camera: "yes", insurance_claim: false, service_zip: "30080", mobile_service: true, preferred_date: "2026-12-21", preferred_window: "morning", contact_preference: "email" } });
    await verifyQuoteRequest({ actorUserId: "member", orgId, requestId: id });
    const d = await draftAcquisitionPlan({ actorUserId: "owner", orgId });
    const a = await approveAcquisitionPlan({ actorUserId: "owner", orgId, planId: d.id });
    expect(a.state).toBe("active"); expect(a.approval).toMatchObject({ status: "approved", by: "owner" });
    const t = new Date("2026-12-10T12:00:00Z");
    const r1 = await runAcquisitionPlan({ actorUserId: "member", orgId, planId: d.id, slot: "s1", now: t });
    expect(r1.run).toMatchObject({ mode: "practice", outcome: "completed", firstPartyRequests: 1 });
    expect(r1.run.note).toMatch(/Nothing was sent/);
    const again = await runAcquisitionPlan({ actorUserId: "member", orgId, planId: d.id, slot: "s1", now: t });
    expect(again.run.id).toBe(r1.run.id);
    expect((await getAcquisitionPlans({ actorUserId: "owner", orgId }))[0]!.runs).toHaveLength(1);
    for (let i = 2; i <= 7; i++) await runAcquisitionPlan({ actorUserId: "member", orgId, planId: d.id, slot: `s${i}`, now: t });
    await expect(runAcquisitionPlan({ actorUserId: "member", orgId, planId: d.id, slot: "s8", now: t })).rejects.toMatchObject({ code: "VALIDATION" });
  });
  it("pause, resume and cancel work; cancel revokes approval; a new draft supersedes the old; expiry stops a plan", async () => {
    await confirmed();
    const d = await draftAcquisitionPlan({ actorUserId: "owner", orgId });
    await approveAcquisitionPlan({ actorUserId: "owner", orgId, planId: d.id });
    expect((await pauseAcquisitionPlan({ actorUserId: "owner", orgId, planId: d.id })).state).toBe("paused");
    await expect(runAcquisitionPlan({ actorUserId: "owner", orgId, planId: d.id })).rejects.toMatchObject({ code: "VALIDATION" });
    expect((await resumeAcquisitionPlan({ actorUserId: "owner", orgId, planId: d.id })).state).toBe("active");
    const d2 = await draftAcquisitionPlan({ actorUserId: "owner", orgId });
    expect(d2.version).toBe(2); expect(d2.supersedes).toBe(d.id);
    const all = await getAcquisitionPlans({ actorUserId: "owner", orgId });
    expect(all.find((p) => p.id === d.id)!.state).toBe("superseded");
    await expect(runAcquisitionPlan({ actorUserId: "owner", orgId, planId: d.id })).rejects.toMatchObject({ code: "VALIDATION" });
    await approveAcquisitionPlan({ actorUserId: "owner", orgId, planId: d2.id });
    const c = await cancelAcquisitionPlan({ actorUserId: "owner", orgId, planId: d2.id });
    expect(c.state).toBe("cancelled"); expect(c.approval.status).toBe("revoked");
    await expect(runAcquisitionPlan({ actorUserId: "owner", orgId, planId: d2.id })).rejects.toMatchObject({ code: "VALIDATION" });
    const d3 = await draftAcquisitionPlan({ actorUserId: "owner", orgId });
    await approveAcquisitionPlan({ actorUserId: "owner", orgId, planId: d3.id });
    const future = new Date(Date.now() + 100 * 86_400_000);
    await expect(runAcquisitionPlan({ actorUserId: "owner", orgId, planId: d3.id, now: future })).rejects.toBeTruthy();
  });
});


describe("review P1: approvals are bound to the plan's policy semantics", () => {
  const approved = async () => { await confirmed(); const d = await draftAcquisitionPlan({ actorUserId: "owner", orgId }); const a = await approveAcquisitionPlan({ actorUserId: "owner", orgId, planId: d.id }); return { d, a }; };
  const rewriteApproval = (planId: string, fn: (core: { approval: Record<string, unknown> }) => void) => withTenant(orgId, async (tx) => {
    const rows = await tx.execute(sql`select content from memory_records where scope_ref = ${"acqplan:" + planId}`);
    const core = JSON.parse((rows as unknown as { rows: { content: string }[] }).rows[0]!.content) as { approval: Record<string, unknown> };
    fn(core);
    await tx.delete(memoryRecords).where(sql`${memoryRecords.tenantId} = ${orgId} AND ${memoryRecords.scopeRef} = ${"acqplan:" + planId}`);   // the table has no UPDATE grant: the service itself rewrites by delete + insert
    await tx.insert(memoryRecords).values({ tenantId: orgId, layer: "org", scopeRef: "acqplan:" + planId, content: JSON.stringify(core), trust: "user", createdByUser: "owner" });
  });
  it("approval stores the digest of the policy it covered, and the digest is what a run is checked against", async () => {
    const { d, a } = await approved();
    expect(a.approval.policy).toMatch(/^[0-9a-f]{32}$/);
    expect(a.approval.policy).toBe(policyDigest(a));
    expect((await runAcquisitionPlan({ actorUserId: "member", orgId, planId: d.id, slot: "ok", now: new Date("2026-12-10T12:00:00Z") })).run.outcome).toBe("completed");
  });
  it("an approval recorded before digests existed (no policy), or against a different policy, cannot run", async () => {
    const { d } = await approved();
    await rewriteApproval(d.id, (c) => { delete c.approval.policy; });
    await expect(runAcquisitionPlan({ actorUserId: "member", orgId, planId: d.id, slot: "legacy" })).rejects.toThrow(/approve it again/);
    await rewriteApproval(d.id, (c) => { c.approval.policy = "0".repeat(32); });
    await expect(runAcquisitionPlan({ actorUserId: "member", orgId, planId: d.id, slot: "other" })).rejects.toThrow(/approve it again/);
    expect((await getAcquisitionPlans({ actorUserId: "owner", orgId }))[0]!.runs).toHaveLength(0);          // nothing was executed
  });
  it("the digest changes with every permission-bearing field, so any material change forces a new approval", async () => {
    const { a } = await approved();
    const base = policyDigest(a);
    const variants: Record<string, typeof a> = {
      "source use": { ...a, sources: a.sources.map((s, i) => (i === 0 ? { ...s, use: s.use === "blocked" ? "practice_only" : "blocked" } : s)) },
      "budget": { ...a, budget: { ...a.budget, maxRunsPerWeek: a.budget.maxRunsPerWeek + 1 } },
      "results per run": { ...a, budget: { ...a.budget, maxResultsPerRun: a.budget.maxResultsPerRun + 1 } },
      "requests per run": { ...a, budget: { ...a.budget, maxRequestsPerRun: a.budget.maxRequestsPerRun + 1 } },
      "permissions": { ...a, permissions: [...a.permissions, "Contact people"] },
      "research": { ...a, research: { ...a.research, allowed: !a.research.allowed } },
      "hosted scheduling": { ...a, schedule: { ...a.schedule, hosted: "on" as unknown as "off" } },
      "human approval points": { ...a, humanApproval: { ...a.humanApproval, for: a.humanApproval.for.slice(1) } },
      "eligibility": { ...a, eligibility: [...a.eligibility, "Anyone"] },
      "stop conditions": { ...a, cancelWhen: a.cancelWhen.slice(1) },
      "strategy status": { ...a, strategies: a.strategies.map((s, i) => (i === 0 ? { ...s, status: s.status === "blocked" ? "practice_ready" as const : "blocked" as const } : s)) },
    };
    for (const [name, v] of Object.entries(variants)) expect(policyDigest(v), name).not.toBe(base);
    expect(policyDigest({ ...a })).toBe(base);
  });
  it("practice-only is enforced independently of the stored approval: a plan that would touch a live source, hosted scheduling or research cannot run", async () => {
    const { a } = await approved();
    expect(() => assertPracticeOnly(a)).not.toThrow();
    expect(() => assertPracticeOnly({ ...a, sources: [...a.sources, { id: "sam_gov", label: "SAM.gov", use: "practice_only", reason: "x" }] })).toThrow(/practice data only/);
    expect(() => assertPracticeOnly({ ...a, research: { ...a.research, allowed: true } })).toThrow(/practice data only/);
    expect(() => assertPracticeOnly({ ...a, schedule: { ...a.schedule, hosted: "on" as unknown as "off" } })).toThrow(/practice data only/);
  });
  it("an approval cannot authorize a future live run: even a matching approval record never makes a non-practice source usable", async () => {
    const { d, a } = await approved();
    expect(a.sources.filter((s) => s.use === "practice_only").every((s) => s.id.startsWith("fixture_"))).toBe(true);
    expect(a.sources.find((s) => s.id === "sam_gov")?.use).toBe("blocked");
    const r = await runAcquisitionPlan({ actorUserId: "member", orgId, planId: d.id, slot: "p", now: new Date("2026-12-10T12:00:00Z") });
    expect(r.run.mode).toBe("practice"); expect(r.run.note).toMatch(/Nothing was sent/);
  });
});
