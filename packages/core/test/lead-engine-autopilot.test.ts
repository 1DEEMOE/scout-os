import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  autopilotTick,
  configureEngine,
  createLeadCard,
  createOrg,
  directDemandFromProfile,
  EngineStore,
  getAutopilotPreflight,
  inviteMember,
  listAutopilotCards,
  listLeadCards,
  MockLedger,
  MockModelProvider,
  mockTools,
  ModelRouter,
  reviewBusinessProfile,
  runAutopilotAllTenants,
  saveAutopilotConfig,
  saveBusinessProfile,
  scoutTools,
  setAutopilotPaused,
  setFeatureFlag,
  stopBoss,
  ToolRegistry,
  touchFirstContactAt,
  updateLeadCardStatus,
} from "../src/index";
import { resetDb, seedUser } from "../../db/test/helpers";

const OWNER = "ap-owner";
const MANAGER = "ap-manager";
const MEMBER = "ap-member";
let orgId: string;

const NOW = new Date("2026-11-04T00:00:00Z");
const ANA_PHONE = "+13145550101";

const PROFILE = {
  vertical: "roofing",
  services: ["Roof repair"],
  idealCustomer: "Homeowners",
  serviceArea: { states: ["TX"], counties: [{ state: "TX", county: "Dallas County" }], center: null },
  settings: { radiusMiles: 10, lookbackDays: 30, minScore: 30 },
};

const SPC = [
  "fema_disaster_number,state,declaration_date,incident_type",
  "4821,TX,2026-09-12,Severe Storm",
].join("\n");

const PROSPECTS = [
  "business_name,phone,address,city,state,zip,category",
  "Ana Diaz,+13145550101,1 Main St,Dallas,TX,75201,homeowner",
  "Ben Ode,+13145550102,2 Oak Ave,Dallas,TX,75202,homeowner",
].join("\n");

async function workspaceReady() {
  await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
  await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_autopilot", enabled: true });
  await saveBusinessProfile({ actorUserId: OWNER, orgId, profile: PROFILE });
  await reviewBusinessProfile({ actorUserId: OWNER, orgId });
  await saveAutopilotConfig({ actorUserId: OWNER, orgId, maxCardsPerRun: 2, dailyCap: 5, quietStartMin: 22 * 60, quietEndMin: 8 * 60 });
}

async function seedStorms(store: EngineStore) {
  await store.upsertSourceSnapshot("spc_storm_reports", SPC);
  await store.upsertSourceSnapshot("dnc_registry", "phone_number\n+13145550102");
  await store.upsertSourceSnapshot("vertical_prospects", PROSPECTS);
}

beforeEach(async () => {
  await resetDb();
  for (const u of [OWNER, MANAGER, MEMBER]) await seedUser(u, `${u}@example.test`);
  configureEngine({
    router: new ModelRouter([new MockModelProvider(() => ({}))], "mock"),
    tools: new ToolRegistry().register(...mockTools(new MockLedger()), ...scoutTools()),
    retryBaseSeconds: 1,
  });
  orgId = (await createOrg({ actorUserId: OWNER, name: "Autopilot Co" })).orgId;
  await inviteMember({ actorUserId: OWNER, orgId, email: `${MANAGER}@example.test`, role: "manager" });
  await inviteMember({ actorUserId: OWNER, orgId, email: `${MEMBER}@example.test`, role: "member" });
});

afterAll(async () => {
  await stopBoss();
});

describe("lead-engine autopilot (M22)", () => {
  it("a bounded tick turns fresh storm demand into plan-version-bound cards", async () => {
    await workspaceReady();
    const store = new EngineStore();
    await seedStorms(store);
    const r = await autopilotTick({ actorUserId: OWNER, orgId, store, now: NOW });
    expect(r.created).toBe(2);
    expect(r.skipped).toBe(0);
    const cards = await listAutopilotCards({ actorUserId: MEMBER, orgId });
    expect(cards).toHaveLength(2);
    expect(cards[0]).toMatchObject({ kind: "outreach_prep", status: "pending", planVersion: 1 });
    // Ana is the cleanest prospect, so she ranks first.
    expect(cards[0]!.payload).toMatchObject({ phone: ANA_PHONE });
    // The tick never contacts anyone — it only prepares.
    const leads = await listLeadCards({ actorUserId: MEMBER, orgId });
    expect(leads.every((l) => l.status === "new")).toBe(true);
  });

  it("refuses to run when the flag is off, the profile is unreviewed, or the caller is staff", async () => {
    await workspaceReady();
    const store = new EngineStore();
    await seedStorms(store);
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_autopilot", enabled: false });
    await expect(autopilotTick({ actorUserId: OWNER, orgId, store, now: NOW })).rejects.toThrow(/autopilot/i);
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_autopilot", enabled: true });
    await expect(autopilotTick({ actorUserId: MEMBER, orgId, store, now: NOW })).rejects.toThrow(/permission/i);
    // Unreviewed profile: no plan version to bind cards to.
    await saveBusinessProfile({ actorUserId: OWNER, orgId, profile: { ...PROFILE, services: ["Roof inspection"] } });
    await expect(autopilotTick({ actorUserId: OWNER, orgId, store, now: NOW })).rejects.toThrow(/review/i);
  });

  it("the pause switch stops the tick cold, honestly reported", async () => {
    await workspaceReady();
    const store = new EngineStore();
    await seedStorms(store);
    await setAutopilotPaused({ actorUserId: OWNER, orgId, paused: true });
    const r = await autopilotTick({ actorUserId: OWNER, orgId, store, now: NOW });
    expect(r).toMatchObject({ created: 0, paused: true });
    expect(await listAutopilotCards({ actorUserId: OWNER, orgId })).toHaveLength(0);
  });

  it("respects maxCardsPerRun and the daily cap, and never double-books a prospect", async () => {
    await workspaceReady();
    await saveAutopilotConfig({ actorUserId: OWNER, orgId, maxCardsPerRun: 1, dailyCap: 1, quietStartMin: 22 * 60, quietEndMin: 8 * 60 });
    const store = new EngineStore();
    await seedStorms(store);
    const first = await autopilotTick({ actorUserId: OWNER, orgId, store, now: NOW });
    expect(first.created).toBe(1);
    const second = await autopilotTick({ actorUserId: OWNER, orgId, store, now: new Date(NOW.getTime() + 60_000) });
    expect(second).toMatchObject({ created: 0, dailyCapReached: true });
    // Next day the cap resets, but Ana already has an open card — Ben is on DNC, so nothing new.
    const third = await autopilotTick({ actorUserId: OWNER, orgId, store, now: new Date("2026-11-05T00:00:00Z") });
    expect(third.created).toBe(0);
  });

  it("preflight names exactly what is missing, in plain words", async () => {
    const pre = await getAutopilotPreflight({ actorUserId: OWNER, orgId });
    expect(pre.ready).toBe(false);
    expect(pre.missing.join(" ")).toMatch(/lead engine/i);
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_autopilot", enabled: true });
    const pre2 = await getAutopilotPreflight({ actorUserId: OWNER, orgId });
    expect(pre2.missing.join(" ")).toMatch(/business profile/i);
    await saveBusinessProfile({ actorUserId: OWNER, orgId, profile: PROFILE });
    await reviewBusinessProfile({ actorUserId: OWNER, orgId });
    const pre3 = await getAutopilotPreflight({ actorUserId: OWNER, orgId });
    expect(pre3.ready).toBe(true);
    expect(pre3.config.maxCardsPerRun).toBeGreaterThan(0);
  });

  it("the first-touch choke point re-checks consent at send time, not just at prep time", async () => {
    await workspaceReady();
    const store = new EngineStore();
    await seedStorms(store);
    await autopilotTick({ actorUserId: OWNER, orgId, store, now: NOW });
    const [card] = await listAutopilotCards({ actorUserId: OWNER, orgId });
    const leads = await listLeadCards({ actorUserId: OWNER, orgId });
    const ana = leads.find((l) => l.phone === ANA_PHONE)!;
    // Consent is revoked between prep and send: Ana lands on DNC.
    await store.upsertSourceSnapshot("dnc_registry", "phone_number\n+13145550102\n+13145550101");
    await expect(
      touchFirstContactAt({ actorUserId: OWNER, orgId, leadId: ana.id, cardId: card!.id, store, now: NOW }),
    ).rejects.toThrow(/do-not-call/i);
    const after = await listLeadCards({ actorUserId: OWNER, orgId });
    expect(after.find((l) => l.phone === ANA_PHONE)!.status).toBe("new");
  });

  it("attributes outcomes honestly: autopilot-generated vs human-assisted (§21)", async () => {
    await workspaceReady();
    const store = new EngineStore();
    await seedStorms(store);
    await autopilotTick({ actorUserId: OWNER, orgId, store, now: NOW });
    const leads = await listLeadCards({ actorUserId: OWNER, orgId });
    const ana = leads.find((l) => l.phone === ANA_PHONE)!;
    const updated = await updateLeadCardStatus({ actorUserId: OWNER, orgId, leadId: ana.id, status: "contacted" });
    expect(updated.attribution).toBe("autopilot_generated");
    // A card a human created from scratch is assisted, even with autopilot on.
    const manual = await createLeadCard({
      actorUserId: OWNER,
      orgId,
      input: directDemandFromProfile(PROFILE, { name: "Walk-in", phone: "+13145550199", need: "Leak" }),
    });
    const m2 = await updateLeadCardStatus({ actorUserId: OWNER, orgId, leadId: manual.id, status: "contacted" });
    expect(m2.attribution).toBe("human_assisted");
  });

  it("runAutopilotAllTenants sweeps every eligible workspace and keeps going past a failure", async () => {
    await workspaceReady();
    const store = new EngineStore();
    await seedStorms(store);
    const second = await createOrg({ actorUserId: OWNER, name: "Second Co" });
    await setFeatureFlag({ actorUserId: OWNER, orgId: second.orgId, flag: "lead_engine", enabled: true });
    await setFeatureFlag({ actorUserId: OWNER, orgId: second.orgId, flag: "lead_autopilot", enabled: true });
    // Second workspace has no profile: it fails, and the sweep reports it without dying.
    const results = await runAutopilotAllTenants({ store, now: NOW });
    const byOrg = new Map(results.map((r) => [r.orgId, r]));
    expect(byOrg.get(orgId)).toMatchObject({ ok: true, created: 2 });
    expect(byOrg.get(second.orgId)).toMatchObject({ ok: false });
    expect(byOrg.get(second.orgId)!.error).toMatch(/profile/i);
  });
});
