import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closePool, withTenant } from "@wos/db";
import { activateAcquisitionPlan, confirmServices, createOrg, getAcquisitionPath, runClientSearch, saveProspect, stopBoss, writePackId, type OnboardingAnswers } from "../src/index";
import { resetDb, seedUser } from "../../db/test/helpers";

afterAll(async () => { await stopBoss(); await closePool(); });
const answers: OnboardingAnswers = {
  businessName: "Ascend Auto Glass", description: "Mobile auto glass company: windshield repair and replacement.", services: "windshield replacement", website: "",
  area: { mode: "radius", city: "Atlanta", state: "GA", radiusMiles: 25 }, idealCustomers: "vehicle owners", objectives: ["new_customers"], exclusions: "",
};
let orgId = "";
beforeEach(async () => { await resetDb(); await seedUser("owner", "owner@example.test"); orgId = (await createOrg({ actorUserId: "owner", name: "Ascend Auto Glass" })).orgId; await withTenant(orgId, (tx) => writePackId(tx, orgId, "auto_glass", "owner")); });
const stage = async (id: string) => (await getAcquisitionPath({ actorUserId: "owner", orgId })).stages.find((s) => s.id === id)!;

describe("acquisition path (read-only)", () => {
  it("starts honest: nothing planned, no live source, nothing monitored", async () => {
    expect((await stage("plan")).state).toBe("needs_you");
    expect((await stage("source")).state).toBe("blocked");
    expect((await stage("monitoring")).state).toBe("not_started");
    expect((await stage("drafts")).detail).toMatch(/live sending is not available/);
    expect((await stage("first_party")).detail).toMatch(/disabled/);
  });
  it("follows the real state: plan, services, saved prospect without a next step", async () => {
    await activateAcquisitionPlan({ actorUserId: "owner", orgId, answers });
    await confirmServices({ actorUserId: "owner", orgId, services: { services: ["windshield replacement"], customerTypes: ["consumer", "commercial", "fleet"] } as never });
    expect((await stage("services")).state).toBe("ready");
    expect((await stage("source")).state).toBe("blocked");
    const o = Object.values((await runClientSearch({ actorUserId: "owner", orgId, demonstration: true })).buckets).flat()[0]!;
    await saveProspect({ actorUserId: "owner", orgId, opportunityId: o.id });
    expect((await stage("next_actions")).state).toBe("needs_you");
    const p = await getAcquisitionPath({ actorUserId: "owner", orgId });
    expect(p.counts.savedProspects).toBe(1); expect(p.liveCommunication).toBe("unavailable");
  });
});
