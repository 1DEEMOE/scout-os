import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closePool, withTenant } from "@wos/db";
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
