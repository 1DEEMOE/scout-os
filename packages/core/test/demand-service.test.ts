import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closePool } from "@wos/db";
import { activateAcquisitionPlan, AppError, confirmServices, createOrg, getFindView, listAuditEvents, runClientSearch, type OnboardingAnswers } from "../src/index";
import { adminQuery, resetDb, seedUser } from "../../db/test/helpers";

afterAll(async () => { await closePool(); });
const glass: OnboardingAnswers = {
  businessName: "Ascend Auto Glass", description: "Mobile auto glass company: windshield repair and replacement.", services: "windshield replacement, chip repair", website: "",
  area: { mode: "radius", city: "Atlanta", state: "GA", radiusMiles: 25 }, idealCustomers: "fleet managers and dealerships", objectives: ["new_customers"], exclusions: "",
};
let orgA = "", orgB = "";
const expectCode = (p: Promise<unknown>, code: AppError["code"]) => expect(p).rejects.toSatisfy((e: unknown) => e instanceof AppError && e.code === code);
const bucketsTotal = (o: { counts: Record<string, number> }) => Object.values(o.counts).reduce((a, b) => a + b, 0);

beforeEach(async () => {
  await resetDb();
  for (const [id, e] of [["owner", "owner@x.test"], ["member", "member@x.test"], ["viewer", "viewer@x.test"], ["other", "other@x.test"]] as const) await seedUser(id, e);
  orgA = (await createOrg({ actorUserId: "owner", name: "Ascend Auto Glass" })).orgId;
  orgB = (await createOrg({ actorUserId: "other", name: "Other Co" })).orgId;
  for (const [u, r] of [["member", "member"], ["viewer", "viewer"]] as const) await adminQuery("INSERT INTO organization_members (tenant_id, user_id, role) VALUES ($1,$2,$3)", [orgA, u, r]);
});

describe("Client Search Engine service", () => {
  it("an empty workspace has nothing to search and says what to do first", async () => {
    const v = await getFindView({ actorUserId: "owner", orgId: orgA });
    expect(v.hasPlan).toBe(false); expect(v.profile).toBeNull();
    const o = await runClientSearch({ actorUserId: "owner", orgId: orgA, demonstration: true });
    expect(o.state).toBe("profile_incomplete"); expect(bucketsTotal(o)).toBe(0); expect(o.blockers.join(" ")).toMatch(/Set up your business/);
  });

  it("services must be confirmed by a manager before any search runs; the search then uses the confirmed profile", async () => {
    expect((await activateAcquisitionPlan({ actorUserId: "owner", orgId: orgA, answers: glass })).ok).toBe(true);
    const pre = await getFindView({ actorUserId: "member", orgId: orgA });
    expect(pre.hasPlan).toBe(true); expect(pre.profile?.ready).toBe(false); expect(pre.proposed?.suggestedServices.length).toBeGreaterThan(0);
    expect((await runClientSearch({ actorUserId: "owner", orgId: orgA, demonstration: true })).state).toBe("profile_incomplete");
    await expectCode(confirmServices({ actorUserId: "member", orgId: orgA, services: { services: ["windshield replacement"] } }), "FORBIDDEN");
    const bad = await confirmServices({ actorUserId: "owner", orgId: orgA, services: { services: [] } });
    expect(bad.ok).toBe(false);
    const ok = await confirmServices({ actorUserId: "owner", orgId: orgA, services: { services: ["windshield replacement", "chip repair"], customerTypes: ["commercial", "fleet"], delivery: "mobile", excluded: ["home window replacement"] } });
    expect(ok).toMatchObject({ ok: true, ready: true });
    await expectCode(getFindView({ actorUserId: "viewer", orgId: orgA }), "FORBIDDEN");   // viewers cannot run searches
    const v = await getFindView({ actorUserId: "member", orgId: orgA });
    expect(v.profile?.ready).toBe(true); expect(v.confirmation?.services).toContain("chip repair");
  });

  it("demonstration results are labelled synthetic, separated into buckets, and traps are left out with reasons", async () => {
    await activateAcquisitionPlan({ actorUserId: "owner", orgId: orgA, answers: glass });
    await confirmServices({ actorUserId: "owner", orgId: orgA, services: { services: ["windshield replacement"], customerTypes: ["commercial", "fleet"] } });
    const o = await runClientSearch({ actorUserId: "member", orgId: orgA, demonstration: true });
    expect(o.state).toBe("results"); expect(o.mode).toBe("demonstration"); expect(o.banner).toMatch(/Synthetic demonstration/);
    const all = Object.values(o.buckets).flat();
    expect(all.length).toBeGreaterThan(0);
    for (const x of all) { expect(x.source.synthetic).toBe(true); expect(x.title).not.toMatch(/distant|closed|unverified|furniture/i); expect(x.caution.length).toBeGreaterThan(10); }
    // the four kinds are reported separately: a bid is not a direct request and a listing is not demand
    expect(o.counts.requesting_customer + o.counts.active_commercial).toBeGreaterThan(0);
    expect(o.buckets.potential_customer.every((x) => x.evidenceClass === "strategic_prospect")).toBe(true);
    expect(Object.keys(o.excluded).length).toBeGreaterThan(0);
    expect(JSON.stringify(o)).not.toMatch(/"rank"|probability/i);
  });

  it("live mode with no connected source reports that honestly and offers real alternatives, never synthetic substitutes", async () => {
    await activateAcquisitionPlan({ actorUserId: "owner", orgId: orgA, answers: glass });
    await confirmServices({ actorUserId: "owner", orgId: orgA, services: { services: ["windshield replacement"] } });
    const o = await runClientSearch({ actorUserId: "owner", orgId: orgA, demonstration: false });
    expect(o.state).toBe("no_live_source"); expect(bucketsTotal(o)).toBe(0); expect(o.banner).toBeNull();
    expect(o.empty?.detail).toMatch(/nothing was invented/); expect(o.alternatives.length).toBeGreaterThan(0);
    expect(o.sourcesUnavailable.every((s) => s.state !== "enabled")).toBe(true);
  });

  it("changing the plan makes the services confirmation stale, so a search cannot run on an unreviewed profile", async () => {
    await activateAcquisitionPlan({ actorUserId: "owner", orgId: orgA, answers: glass });
    await confirmServices({ actorUserId: "owner", orgId: orgA, services: { services: ["windshield replacement"] } });
    await activateAcquisitionPlan({ actorUserId: "owner", orgId: orgA, confirmReplace: true, answers: { ...glass, description: "Mobile auto glass and window tint.", services: "window tint" } });
    const v = await getFindView({ actorUserId: "owner", orgId: orgA });
    expect(v.confirmationStale).toBe(true); expect(v.profile?.ready).toBe(false);
    expect((await runClientSearch({ actorUserId: "owner", orgId: orgA, demonstration: true })).state).toBe("profile_incomplete");
  });

  it("another workspace sees nothing of this one, and an unplaced territory blocks the search", async () => {
    await activateAcquisitionPlan({ actorUserId: "owner", orgId: orgA, answers: glass });
    await confirmServices({ actorUserId: "owner", orgId: orgA, services: { services: ["windshield replacement"] } });
    await expectCode(getFindView({ actorUserId: "other", orgId: orgA }), "NOT_FOUND");
    expect((await getFindView({ actorUserId: "other", orgId: orgB })).hasPlan).toBe(false);
    // Onboarding itself refuses an unplaced territory, so no plan exists and the search says to finish setup; it never guesses a place.
    const act = await activateAcquisitionPlan({ actorUserId: "other", orgId: orgB, answers: { ...glass, area: { mode: "radius", city: "Smalltown", state: "GA", radiusMiles: 25 } } });
    expect(act.ok).toBe(false);
    expect((await confirmServices({ actorUserId: "other", orgId: orgB, services: { services: ["windshield replacement"] } })).ok).toBe(false);
    const o = await runClientSearch({ actorUserId: "other", orgId: orgB, demonstration: true });
    expect(o.state).toBe("profile_incomplete"); expect(bucketsTotal(o)).toBe(0);
  });

  it("audits searches with counts only, never the owner's text", async () => {
    await activateAcquisitionPlan({ actorUserId: "owner", orgId: orgA, answers: glass });
    await confirmServices({ actorUserId: "owner", orgId: orgA, services: { services: ["windshield replacement"] } });
    await runClientSearch({ actorUserId: "owner", orgId: orgA, demonstration: true, request: "windshield replacement near Atlanta" });
    const ev = await listAuditEvents({ actorUserId: "owner", orgId: orgA });
    const s = ev.filter((e) => e.action === "demand.find.search");
    expect(s.length).toBe(1); expect(JSON.stringify(s[0]!.metadata)).not.toMatch(/windshield/);
  });
});
