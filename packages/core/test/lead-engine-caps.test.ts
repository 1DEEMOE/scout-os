import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { intelligenceSources, opportunities, prospects, signalObservations, withTenant } from "@wos/db";
import {
  configureEngine,
  createOrg,
  engineCapStatus,
  engineFirstTouchGate,
  importProspects,
  MockLedger,
  MockModelProvider,
  mockTools,
  ModelRouter,
  operatorSetPlan,
  reviewBusinessProfile,
  saveBusinessProfile,
  scoutTools,
  setFeatureFlag,
  stopBoss,
  syncEngineSource,
  takeEngineAllowance,
  ToolRegistry,
  runEngineScan,
  uploadStormReports,
} from "../src/index";
import { resetDb, seedUser } from "../../db/test/helpers";
import { auditActions } from "./engine-helpers";

const OWNER = "cap-owner";
let orgId: string;
const NOW = new Date("2026-11-04T00:00:00Z");

const SPC = `Time,Size,Location,County,State,Lat,Lon,Comments
2105,175,2 W Richardson,Dallas,TX,32.95,-96.76,Golf ball size hail. (FWD)
`;
const PROSPECTS = `name,email,address,city,county,state,zip,lat,lon
Ana Diaz,ana@example.test,1 Elm St,Richardson,Dallas,TX,75080,32.96,-96.74
`;
const PROFILE = {
  vertical: "roofing",
  services: ["Roof inspection"],
  idealCustomer: "Homeowners",
  serviceArea: { states: ["TX"], counties: [{ state: "TX", county: "Dallas County" }], center: null },
  settings: { radiusMiles: 10, lookbackDays: 30, minScore: 30 },
};

async function ready() {
  await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
  await saveBusinessProfile({ actorUserId: OWNER, orgId, profile: PROFILE });
  await reviewBusinessProfile({ actorUserId: OWNER, orgId });
}

beforeEach(async () => {
  await resetDb();
  await seedUser(OWNER, `${OWNER}@example.test`);
  configureEngine({
    router: new ModelRouter([new MockModelProvider(() => ({}))], "mock"),
    tools: new ToolRegistry().register(...mockTools(new MockLedger()), ...scoutTools()),
    retryBaseSeconds: 1,
  });
  orgId = (await createOrg({ actorUserId: OWNER, name: "Caps Co" })).orgId;
});

afterAll(async () => {
  await stopBoss();
});

describe("monthly caps", () => {
  it("reports the Starter limits and zero usage on a fresh org", async () => {
    const status = await withTenant(orgId, (tx) => engineCapStatus(tx, orgId, NOW));
    expect(status.month).toBe("2026-11");
    expect(status.limits).toEqual({ signals: 500, leads: 50, intake: 200 });
    expect(status.used).toEqual({ signals: 0, leads: 0, intake: 0 });
  });

  it("grants partially at the limit and audits the shortfall as denied", async () => {
    const granted = await withTenant(orgId, async (tx) => {
      const first = await takeEngineAllowance(tx, orgId, "leads", 50, { type: "user", id: OWNER }, NOW);
      const second = await takeEngineAllowance(tx, orgId, "leads", 10, { type: "user", id: OWNER }, NOW);
      return { first, second, status: await engineCapStatus(tx, orgId, NOW) };
    });
    expect(granted.first).toBe(50);
    expect(granted.second).toBe(0); // cap is exactly exhausted
    expect(granted.status.used.leads).toBe(50);
    const hits = (await auditActions(orgId)).filter((a) => a.action === "lead_engine.cap.hit");
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ outcome: "denied", metadata: { kind: "leads", limit: 50, requested: 10, granted: 0 } });
  });

  it("accumulates across calls within the month", async () => {
    const used = await withTenant(orgId, async (tx) => {
      await takeEngineAllowance(tx, orgId, "signals", 120, { type: "user", id: OWNER }, NOW);
      await takeEngineAllowance(tx, orgId, "signals", 30, { type: "user", id: OWNER }, NOW);
      return (await engineCapStatus(tx, orgId, NOW)).used.signals;
    });
    expect(used).toBe(150);
  });

  it("is uncapped on Enterprise", async () => {
    await operatorSetPlan(orgId, "enterprise", "test");
    const granted = await withTenant(orgId, async (tx) => {
      const n = await takeEngineAllowance(tx, orgId, "signals", 999999, { type: "user", id: OWNER }, NOW);
      return { n, status: await engineCapStatus(tx, orgId, NOW) };
    });
    expect(granted.n).toBe(999999);
    expect(granted.status.limits).toBeNull();
  });

  it("an exhausted lead cap stops the scan with stoppedByCap, not an error", async () => {
    await ready();
    await uploadStormReports({ actorUserId: OWNER, orgId, csv: SPC, reportDay: "2026-11-01" });
    await importProspects({ actorUserId: OWNER, orgId, csv: PROSPECTS, label: "Past customers", usageRights: "Our own customer list from past jobs.", attest: true });
    await withTenant(orgId, (tx) => takeEngineAllowance(tx, orgId, "leads", 50, { type: "user", id: OWNER }, NOW));
    const result = await runEngineScan({ actorUserId: OWNER, orgId }, NOW);
    expect(result.created).toBe(0);
    expect(result.stoppedByCap).toBe(true);
    expect(result.stoppedByQuota).toBe(false);
  });

  it("an exhausted signal cap trims the sync and says so", async () => {
    await ready();
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_src_pest", enabled: true });
    await withTenant(orgId, (tx) => takeEngineAllowance(tx, orgId, "signals", 500, { type: "user", id: OWNER }, NOW));
    const r = await syncEngineSource({ actorUserId: OWNER, orgId, sourceId: "pest" }, NOW);
    expect(r.capped).toBe(true);
    expect(r.note).toBe("Signal cap reached for this month; some signals were skipped.");
    expect(r.added).toBe(0);
  });
});

describe("first-touch gate", () => {
  async function leadWithPhone(phone: string | null): Promise<string> {
    await uploadStormReports({ actorUserId: OWNER, orgId, csv: SPC, reportDay: "2026-11-01" });
    await withTenant(orgId, async (tx) => {
      const [src] = await tx
        .insert(intelligenceSources)
        .values({ tenantId: orgId, kind: "customer_import", label: "Gate test", usageRights: "Our own customer list.", attestation: "owner attested", attestedBy: OWNER, attestedAt: NOW, createdBy: OWNER })
        .returning({ id: intelligenceSources.id });
      const [sig] = await tx.select({ id: signalObservations.id }).from(signalObservations).limit(1);
      const [p] = await tx
        .insert(prospects)
        .values({ tenantId: orgId, sourceId: src!.id, name: "Ana Diaz", phone, county: "Dallas", state: "TX", dedupeKey: `gate:${phone}`, retentionUntil: new Date("2027-01-01T00:00:00Z") })
        .returning({ id: prospects.id });
      const [o] = await tx
        .insert(opportunities)
        .values({ tenantId: orgId, prospectId: p!.id, vertical: "roofing", stage: "prospect", score: 80, scoreBreakdown: {}, explanation: {}, signalIds: [sig!.id] })
        .returning({ id: opportunities.id });
      return o!.id;
    });
    return withTenant(orgId, async (tx) => {
      const [o] = await tx.select({ id: opportunities.id }).from(opportunities).limit(1);
      return o!.id;
    });
  }

  it("blocks when the prospect has no usable phone", async () => {
    await ready();
    const id = await leadWithPhone(null);
    const d = await withTenant(orgId, (tx) => engineFirstTouchGate(tx, { tenantId: orgId, actorId: OWNER, opportunityId: id, business: "Caps Co", timeZone: "America/Chicago", now: new Date("2026-12-04T16:00:00Z") }));
    expect(d).toMatchObject({ allowed: false, reason: "no_phone", body: null });
  });

  it("allows inside the pack window with STOP and HELP in the exact body", async () => {
    await ready();
    const id = await leadWithPhone("+1 214-555-0100");
    // 2026-12-04T16:00Z is 10:00 in America/Chicago — inside 8–21.
    const d = await withTenant(orgId, (tx) => engineFirstTouchGate(tx, { tenantId: orgId, actorId: OWNER, opportunityId: id, business: "Caps Co", timeZone: "America/Chicago", now: new Date("2026-12-04T16:00:00Z") }));
    expect(d.allowed).toBe(true);
    expect(d.reason).toBeNull();
    expect(d.body).toMatch(/STOP/);
    expect(d.body).toMatch(/HELP/);
    expect(d.body).toContain("Caps Co");
    expect(d.to).toBe("+12145550100");
  });

  it("blocks in the pack quiet hours, recipient local time", async () => {
    await ready();
    const id = await leadWithPhone("+1 214-555-0100");
    // 2026-12-05T04:00Z is 22:00 in America/Chicago — inside the 21–8 quiet window.
    const d = await withTenant(orgId, (tx) => engineFirstTouchGate(tx, { tenantId: orgId, actorId: OWNER, opportunityId: id, business: "Caps Co", timeZone: "America/Chicago", now: new Date("2026-12-05T04:00:00Z") }));
    expect(d).toMatchObject({ allowed: false, reason: "quiet_hours", body: null });
  });

  it("fails closed on an unknown timezone", async () => {
    await ready();
    const id = await leadWithPhone("+1 214-555-0100");
    const d = await withTenant(orgId, (tx) => engineFirstTouchGate(tx, { tenantId: orgId, actorId: OWNER, opportunityId: id, business: "Caps Co", timeZone: "Not/AZone", now: new Date("2026-12-04T16:00:00Z") }));
    expect(d.allowed).toBe(false);
  });
});
