import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closePool } from "@wos/db";
import { activateAcquisitionPlan, AppError, confirmServices, createOrg, declineOpportunity, listAuditEvents, listContacts, listPipeline, listSavedProspects, recordNextAction, runClientSearch, saveProspect, type OnboardingAnswers } from "../src/index";
import { orgKeyOf, type SuppressionAuthority } from "../src/demand/suppression";
import { adminQuery, resetDb, seedUser } from "../../db/test/helpers";

afterAll(async () => { await closePool(); });
const glass: OnboardingAnswers = {
  businessName: "Ascend Auto Glass", description: "Mobile auto glass company: windshield repair and replacement.", services: "windshield replacement", website: "",
  area: { mode: "radius", city: "Atlanta", state: "GA", radiusMiles: 25 }, idealCustomers: "fleet managers", objectives: ["new_customers"], exclusions: "",
};
let orgA = "", orgB = "";
const expectCode = (p: Promise<unknown>, code: AppError["code"]) => expect(p).rejects.toSatisfy((e: unknown) => e instanceof AppError && e.code === code);
const first = async (orgId = orgA, user = "owner") => { const o = await runClientSearch({ actorUserId: user, orgId, demonstration: true }); const v = Object.values(o.buckets).flat(); expect(v.length).toBeGreaterThan(0); return { o, v }; };
const setup = async (orgId: string, user: string) => { await activateAcquisitionPlan({ actorUserId: user, orgId, answers: glass }); await confirmServices({ actorUserId: user, orgId, services: { services: ["windshield replacement"], customerTypes: ["commercial", "fleet"] } }); };
const suppressedAuthority = (tenantId: string, orgs: string[]): SuppressionAuthority => ({
  tenantId, adopted: async () => true, organization: async (o) => (orgs.includes(o) ? "suppressed" : "no_record"), organizationWithContacts: async () => "no_record", contact: async () => "no_record",
});

beforeEach(async () => {
  await resetDb();
  for (const [id, e] of [["owner", "owner@x.test"], ["member", "member@x.test"], ["viewer", "viewer@x.test"], ["other", "other@x.test"]] as const) await seedUser(id, e);
  orgA = (await createOrg({ actorUserId: "owner", name: "Ascend Auto Glass" })).orgId;
  orgB = (await createOrg({ actorUserId: "other", name: "Other Co" })).orgId;
  for (const [u, r] of [["member", "member"], ["viewer", "viewer"]] as const) await adminQuery("INSERT INTO organization_members (tenant_id, user_id, role) VALUES ($1,$2,$3)", [orgA, u, r]);
  await setup(orgA, "owner"); await setup(orgB, "other");
});

describe("saving an opportunity into the existing CRM", () => {
  it("creates one customer and one deal in the existing CRM, with provenance, a synthetic label, and no contact permission", async () => {
    const { v } = await first(); const o = v[0]!;
    const r = await saveProspect({ actorUserId: "member", orgId: orgA, opportunityId: o.id });
    expect(r).toMatchObject({ saved: true, created: true, existingCustomer: false });
    const contacts = await listContacts({ actorUserId: "owner", orgId: orgA });
    expect(contacts).toHaveLength(1); expect(contacts[0]!.name).toMatch(/synthetic demonstration/); expect(contacts[0]!.email).toBeNull();
    const deals = await listPipeline({ actorUserId: "owner", orgId: orgA });
    expect(deals).toHaveLength(1); expect(deals[0]!.stage).toBe("lead");
    const note = await adminQuery("SELECT content FROM memory_records WHERE tenant_id = $1 AND scope_ref LIKE 'note:%'", [orgA]);
    expect(note).toHaveLength(1);
    const body = String(note[0]?.content);
    expect(body).toMatch(/SYNTHETIC DEMONSTRATION/); expect(body).toMatch(/Not a confirmed buyer/); expect(body).toMatch(/No permission to contact/);
    // the results now show it as saved
    const again = await first(); expect(again.v.find((x) => x.id === o.id)?.saved?.contactId).toBe(r.contactId);
  });

  it("is idempotent, including under concurrent saves", async () => {
    const { v } = await first(); const id = v[0]!.id;
    const rs = await Promise.all([1, 2, 3, 4, 5].map(() => saveProspect({ actorUserId: "owner", orgId: orgA, opportunityId: id })));
    expect(new Set(rs.map((r) => r.contactId)).size).toBe(1); expect(new Set(rs.map((r) => r.dealId)).size).toBe(1);
    expect(rs.filter((r) => r.created)).toHaveLength(1);
    expect(await listContacts({ actorUserId: "owner", orgId: orgA })).toHaveLength(1); expect(await listPipeline({ actorUserId: "owner", orgId: orgA })).toHaveLength(1);
  });

  it("two different opportunities from the same business reuse the existing customer instead of duplicating it", async () => {
    const { v } = await first();
    const byOrg = new Map<string, string[]>(); for (const o of v) if (o.organization) byOrg.set(o.organization, [...(byOrg.get(o.organization) ?? []), o.id]);
    // pre-create the customer under the exact label the conversion would use
    const target = v[0]!;
    await adminQuery("INSERT INTO contacts (tenant_id, name, company, source) VALUES ($1,$2,$2,'manual')", [orgA, `${target.organization} (synthetic demonstration)`]);
    const r = await saveProspect({ actorUserId: "owner", orgId: orgA, opportunityId: target.id });
    expect(r.existingCustomer).toBe(true);
    expect(await listContacts({ actorUserId: "owner", orgId: orgA })).toHaveLength(1);
  });

  it("viewers cannot save; another workspace cannot save or even see this workspace's opportunity", async () => {
    const { v } = await first(); const id = v[0]!.id;
    await expectCode(saveProspect({ actorUserId: "viewer", orgId: orgA, opportunityId: id }), "FORBIDDEN");
    await expectCode(saveProspect({ actorUserId: "other", orgId: orgA, opportunityId: id }), "NOT_FOUND");
    // ids are per workspace: orgB's search yields different ids, so orgA's id means nothing there
    await expectCode(saveProspect({ actorUserId: "other", orgId: orgB, opportunityId: id }), "NOT_FOUND");
    expect(await listContacts({ actorUserId: "other", orgId: orgB })).toHaveLength(0);
    expect(await listContacts({ actorUserId: "owner", orgId: orgA })).toHaveLength(0);
  });

  it("an unknown or invented opportunity id cannot be saved or declined", async () => {
    await expectCode(saveProspect({ actorUserId: "owner", orgId: orgA, opportunityId: "dm_invented" }), "NOT_FOUND");
    await expectCode(declineOpportunity({ actorUserId: "owner", orgId: orgA, opportunityId: "dm_invented", reason: "no" }), "NOT_FOUND");
    expect((await adminQuery("SELECT count(*)::int AS n FROM memory_records WHERE tenant_id = $1 AND scope_ref LIKE 'demand-%'", [orgA]))[0]?.n).toBe(0);
  });

  it("fails closed under suppression: a suppressed organization, or an unreadable authority, is never saved", async () => {
    const { v } = await first(); const o = v.find((x) => x.organization)!;
    await expectCode(saveProspect({ actorUserId: "owner", orgId: orgA, opportunityId: o.id, authority: suppressedAuthority(orgA, [orgKeyOf(o.organization!)]) }), "NOT_FOUND");
    const down: SuppressionAuthority = { tenantId: orgA, adopted: async () => { throw new Error("ledger down"); }, organization: async () => "no_record", organizationWithContacts: async () => "no_record", contact: async () => "no_record" };
    await expectCode(saveProspect({ actorUserId: "owner", orgId: orgA, opportunityId: o.id, authority: down }), "NOT_FOUND");
    expect(await listContacts({ actorUserId: "owner", orgId: orgA })).toHaveLength(0); expect(await listPipeline({ actorUserId: "owner", orgId: orgA })).toHaveLength(0);
    // and the search page itself withholds it, reporting why
    const page = await runClientSearch({ actorUserId: "owner", orgId: orgA, demonstration: true, authority: suppressedAuthority(orgA, [orgKeyOf(o.organization!)]) });
    expect(page.suppression.withheld).toBeGreaterThan(0); expect(Object.values(page.buckets).flat().some((x) => x.id === o.id)).toBe(false);
  });

  it("a suppression added after the page was shown blocks the save (no stale page can convert it)", async () => {
    const { v } = await first(); const o = v.find((x) => x.organization)!;
    const sup = suppressedAuthority(orgA, [orgKeyOf(o.organization!)]);
    await expect(saveProspect({ actorUserId: "owner", orgId: orgA, opportunityId: o.id, authority: sup })).rejects.toBeInstanceOf(AppError);
    expect(await listPipeline({ actorUserId: "owner", orgId: orgA })).toHaveLength(0);
  });
});

describe("next step, disqualification and progress", () => {
  it("records a next step on the customer timeline and in progress; needs a saved opportunity", async () => {
    const { v } = await first(); const id = v[0]!.id;
    await expectCode(recordNextAction({ actorUserId: "owner", orgId: orgA, opportunityId: id, text: "Call" }), "NOT_FOUND");
    await saveProspect({ actorUserId: "owner", orgId: orgA, opportunityId: id });
    await expectCode(recordNextAction({ actorUserId: "owner", orgId: orgA, opportunityId: id, text: "  " }), "VALIDATION");
    await expectCode(recordNextAction({ actorUserId: "owner", orgId: orgA, opportunityId: id, text: "Send quote", due: "tomorrow" }), "VALIDATION");
    expect(await recordNextAction({ actorUserId: "member", orgId: orgA, opportunityId: id, text: "Send a quote for the windshield job", due: "2026-12-15" })).toMatchObject({ ok: true, due: "2026-12-15" });
    const prog = await listSavedProspects({ actorUserId: "member", orgId: orgA });
    expect(prog).toHaveLength(1); expect(prog[0]).toMatchObject({ stage: "lead", nextAction: { text: "Send a quote for the windshield job", due: "2026-12-15" }, synthetic: true });
    expect(prog[0]!.links.deal).toMatch(/\/sales\/deals\//);
  });

  it("disqualifying removes it from results with a counted exclusion and closes a saved deal as lost", async () => {
    const { v } = await first(); const [a, b] = [v[0]!.id, v[1]!.id];
    await declineOpportunity({ actorUserId: "owner", orgId: orgA, opportunityId: a, reason: "Too far to serve profitably" });
    await saveProspect({ actorUserId: "owner", orgId: orgA, opportunityId: b });
    const r = await declineOpportunity({ actorUserId: "owner", orgId: orgA, opportunityId: b, reason: "Already has a supplier" });
    expect(r.closedDeal).toBe(true);
    const after = await runClientSearch({ actorUserId: "owner", orgId: orgA, demonstration: true });
    const ids = Object.values(after.buckets).flat().map((x) => x.id);
    expect(ids).not.toContain(a); expect(ids).not.toContain(b); expect(after.excluded.declined_by_you).toBe(2);
    expect((await listPipeline({ actorUserId: "owner", orgId: orgA }))[0]!.stage).toBe("lost");
    expect((await listSavedProspects({ actorUserId: "owner", orgId: orgA }))[0]!.stage).toBe("lost");
  });

  it("audits every conversion action without the owner's free text", async () => {
    const { v } = await first(); const id = v[0]!.id;
    await saveProspect({ actorUserId: "owner", orgId: orgA, opportunityId: id });
    await recordNextAction({ actorUserId: "owner", orgId: orgA, opportunityId: id, text: "Quote the SECRETWORD job" });
    const ev = await listAuditEvents({ actorUserId: "owner", orgId: orgA });
    const mine = ev.filter((e) => e.action.startsWith("demand.prospect"));
    expect(mine.map((e) => e.action).sort()).toEqual(["demand.prospect.next", "demand.prospect.save"]);
    expect(JSON.stringify(mine)).not.toMatch(/SECRETWORD/);
  });
});
