import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closePool, withTenant } from "@wos/db";
import {
  activateAcquisitionPlan, advanceJob, assignCrew, confirmJobsPricing, confirmServices, createOrg, dispatchJob, getJob, inviteMember, jobsTools, listContacts, prepareEstimate, recordJobOutcome,
  recordPracticeQuoteRequest, requestEstimateSend, runClientSearch, saveJobsBusinessFields, saveProspect, scheduleJob, startQuoteFromRequest, stopBoss, verifyQuoteRequest, writePackId, type OnboardingAnswers,
} from "../src/index";
import { resetDb, seedUser } from "../../db/test/helpers";

afterAll(async () => { await stopBoss(); await closePool(); });
const glass: OnboardingAnswers = {
  businessName: "Ascend Auto Glass", description: "Mobile auto glass company: windshield repair and replacement.", services: "windshield replacement", website: "",
  area: { mode: "radius", city: "Atlanta", state: "GA", radiusMiles: 25 }, idealCustomers: "vehicle owners", objectives: ["new_customers"], exclusions: "",
};
const ANSWERS = { glass_service: "windshield", vehicle_year: 2019, vehicle_make: "Honda", vehicle_model: "Accord", adas_camera: "yes", insurance_claim: false, service_zip: "30080", mobile_service: true, preferred_date: "2026-12-15", preferred_window: "morning", contact_preference: "email" };
let orgId = "";

beforeEach(async () => {
  await resetDb();
  for (const u of ["owner", "member", "viewer", "outsider"]) await seedUser(u, `${u}@example.test`);
  orgId = (await createOrg({ actorUserId: "owner", name: "Ascend Auto Glass" })).orgId;
  await inviteMember({ actorUserId: "owner", orgId, email: "member@example.test", role: "member" });
  await inviteMember({ actorUserId: "owner", orgId, email: "viewer@example.test", role: "viewer" });
  await withTenant(orgId, (tx) => writePackId(tx, orgId, "auto_glass", "owner"));
  await activateAcquisitionPlan({ actorUserId: "owner", orgId, answers: glass });
  await confirmServices({ actorUserId: "owner", orgId, services: { services: ["windshield replacement"], customerTypes: ["consumer", "commercial", "fleet"] } as never });
});

const find = async () => Object.values((await runClientSearch({ actorUserId: "owner", orgId, demonstration: true })).buckets).flat();

describe("first-party quote capture (practice mode): request to revenue", () => {
  it("runs every transition on the real services", async () => {
    // 1 request
    const { id } = await recordPracticeQuoteRequest({ actorUserId: "member", orgId, customerName: "Pat Example (practice)", customerEmail: "pat@example.test", answers: ANSWERS });
    // 2 an UNVERIFIED request is never shown as a lead
    const isMine = (o: { title: string }) => o.title.startsWith("Quote request:");
    expect((await find()).find(isMine)).toBeUndefined();
    // 3 verification (attested by staff) makes it a verified first-party signal in Lead Finder, still labelled practice
    await verifyQuoteRequest({ actorUserId: "member", orgId, requestId: id, note: "called back, confirmed" });
    const hit = (await find()).find(isMine);
    expect(hit).toBeTruthy();
    expect(JSON.stringify(hit)).toMatch(/practice|synthetic/i);
    // 4 Lead Finder -> CRM
    const saved = await saveProspect({ actorUserId: "member", orgId, opportunityId: hit!.id });
    expect(saved.saved).toBe(true);
    expect((await listContacts({ actorUserId: "owner", orgId })).length).toBeGreaterThan(0);
    // 5 quote
    const { jobId } = await startQuoteFromRequest({ actorUserId: "member", orgId, requestId: id });
    expect((await startQuoteFromRequest({ actorUserId: "member", orgId, requestId: id })).jobId).toBe(jobId);
    const { estimate } = await prepareEstimate({ actorUserId: "owner", orgId, jobId });
    expect(estimate.totalCents).toBe(34900 + 19900 + 3500);
    await confirmJobsPricing({ actorUserId: "owner", orgId });
    await saveJobsBusinessFields({ actorUserId: "owner", orgId, fields: { business_address: "9 Depot Rd" } });
    await requestEstimateSend({ actorUserId: "owner", orgId, jobId });
    await jobsTools()[0]!.execute({ tenantId: orgId, taskId: "t1", agentId: "a1", idempotencyKey: "k1" }, { jobId });
    // 6 booking
    await recordJobOutcome({ actorUserId: "owner", orgId, jobId, outcome: "booked" });
    await scheduleJob({ actorUserId: "owner", orgId, jobId, scheduledFor: new Date("2026-12-15T15:00:00Z") });
    await assignCrew({ actorUserId: "owner", orgId, jobId, memberIds: ["member"] });
    await dispatchJob({ actorUserId: "owner", orgId, jobId });
    // 7 completion and revenue
    await advanceJob({ actorUserId: "member", orgId, jobId, to: "in_progress" });
    const done = await advanceJob({ actorUserId: "member", orgId, jobId, to: "done" });
    expect(done.status).toBe("done");
    expect((await getJob({ actorUserId: "owner", orgId, jobId })).estimate?.totalCents).toBe(58300);
  });

  it("refuses a quote before verification, to viewers, to other workspaces, and for the wrong business type", async () => {
    const { id } = await recordPracticeQuoteRequest({ actorUserId: "member", orgId, customerName: "Pat", customerEmail: "pat@example.test", answers: ANSWERS });
    await expect(startQuoteFromRequest({ actorUserId: "member", orgId, requestId: id })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(recordPracticeQuoteRequest({ actorUserId: "viewer", orgId, customerName: "x", customerEmail: "x@example.test", answers: ANSWERS })).rejects.toBeTruthy();
    await expect(verifyQuoteRequest({ actorUserId: "outsider", orgId, requestId: id })).rejects.toBeTruthy();
    await expect(recordPracticeQuoteRequest({ actorUserId: "member", orgId, customerName: "Pat", customerEmail: "bad", answers: ANSWERS })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(recordPracticeQuoteRequest({ actorUserId: "member", orgId, customerName: "Pat", customerEmail: "p@example.test", answers: { ...ANSWERS, vehicle_make: "" } })).rejects.toMatchObject({ code: "VALIDATION" });
    await withTenant(orgId, (tx) => writePackId(tx, orgId, "moving", "owner"));
    await expect(recordPracticeQuoteRequest({ actorUserId: "member", orgId, customerName: "Pat", customerEmail: "p@example.test", answers: ANSWERS })).rejects.toMatchObject({ code: "VALIDATION" });
  });
});
