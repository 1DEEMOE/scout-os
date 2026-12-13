import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  AppError,
  configureEngine,
  createOrg,
  engineConfig,
  importProspects,
  inviteMember,
  listLeadPacks,
  listOpportunities,
  MockLedger,
  MockModelProvider,
  mockTools,
  readQualification,
  readAttributionOrigin,
  ModelRouter,
  reviewBusinessProfile,
  runEngineScan,
  saveBusinessProfile,
  saveEngineConfig,
  scoreEngineMatch,
  scoutTools,
  setAgentsPaused,
  setFeatureFlag,
  stopBoss,
  ToolRegistry,
  uploadStormReports,
  validateLeadPack,
  leadPack,
} from "../src/index";
import { resetDb, seedUser } from "../../db/test/helpers";
import { auditActions } from "./engine-helpers";

const OWNER = "le-owner";
const MEMBER = "le-member";
const VIEWER = "le-viewer";

let orgId: string;
const NOW = new Date("2026-11-04T00:00:00Z");

// Same Dallas-area SPC day the scout tests use.
const SPC = `Time,F_Scale,Location,County,State,Lat,Lon,Comments
2310,UNK,3 N Plano,Collin,TX,33.06,-96.70,Brief tornado reported by trained spotter. (FWD)
Time,Speed,Location,County,State,Lat,Lon,Comments
2200,65,Mesquite,Dallas,TX,32.77,-96.60,Measured gust. (FWD)
Time,Size,Location,County,State,Lat,Lon,Comments
2105,175,2 W Richardson,Dallas,TX,32.95,-96.76,Golf ball size hail. (FWD)
`;
const PROSPECTS = `name,email,address,city,county,state,zip,lat,lon
Ana Diaz,ana@example.test,1 Elm St,Richardson,Dallas,TX,75080,32.96,-96.74
Ben Ode,,2 Oak St,Mesquite,Dallas,TX,75149,,,
`;
const PROFILE = {
  vertical: "roofing",
  services: ["Roof inspection"],
  idealCustomer: "Homeowners",
  serviceArea: { states: [], counties: [{ state: "TX", county: "Dallas County" }], center: null },
  settings: { radiusMiles: 10, lookbackDays: 30, minScore: 30 },
};

async function ready() {
  await saveBusinessProfile({ actorUserId: OWNER, orgId, profile: PROFILE });
  await reviewBusinessProfile({ actorUserId: OWNER, orgId });
  await uploadStormReports({ actorUserId: OWNER, orgId, csv: SPC, reportDay: "2026-11-01" });
  await importProspects({ actorUserId: OWNER, orgId, csv: PROSPECTS, label: "Past customers", usageRights: "Our own customer list from past jobs.", attest: true });
}

beforeEach(async () => {
  await resetDb();
  for (const u of [OWNER, MEMBER, VIEWER]) await seedUser(u, `${u}@example.test`);
  configureEngine({
    router: new ModelRouter([new MockModelProvider(() => ({}))], "mock"),
    tools: new ToolRegistry().register(...mockTools(new MockLedger()), ...scoutTools()),
    retryBaseSeconds: 1,
  });
  orgId = (await createOrg({ actorUserId: OWNER, name: "Engine Co" })).orgId;
  await inviteMember({ actorUserId: OWNER, orgId, email: `${MEMBER}@example.test`, role: "member" });
  await inviteMember({ actorUserId: OWNER, orgId, email: `${VIEWER}@example.test`, role: "viewer" });
});

afterAll(async () => {
  await stopBoss();
});

describe("industry packs", () => {
  it("ships eight packs, all structurally valid", () => {
    const packs = listLeadPacks();
    expect(packs.map((p) => p.id)).toEqual(["roofing", "auto_glass", "plumbing", "hvac", "generic", "pest_control", "solar", "telecom"]);
    for (const p of packs) expect(validateLeadPack(p), p.id).toEqual([]);
  });

  it("never claims damage in any customer-facing copy", () => {
    const bad = /\b(damaged|has damage|needs (a )?(new )?)\b/i;
    for (const p of listLeadPacks()) {
      const texts = [
        p.smsTemplate,
        p.whyRelevant,
        p.limitations,
        p.describeSignal({ kind: "hail", magnitude: 2, magnitudeUnit: "in" }),
        p.describeSignal({ kind: "permit", magnitude: null, magnitudeUnit: null }),
      ];
      for (const t of texts) expect(t, `${p.id}: ${t}`).not.toMatch(bad);
    }
  });

  it("scores the ADR example: hail 1.75 in., 2 days old, 2 miles, attested import = 80", () => {
    const r = scoreEngineMatch(leadPack("roofing")!, {
      signal: { kind: "hail", magnitude: 1.75, magnitudeUnit: "in", eventAt: new Date("2026-11-02T00:00:00Z") },
      distanceMiles: 2,
      reliability: "import_with_coordinates",
      engaged: false,
      now: new Date("2026-11-04T00:00:00Z"),
    });
    expect(r.breakdown).toMatchObject({
      signalRelevance: { points: 30 },
      freshness: { points: 20 },
      geographicFit: { points: 20 },
      dataReliability: { points: 10 },
      verifiedEngagement: { points: 0 },
    });
    expect(r.score).toBe(80);
  });
});

describe("engine scan", () => {
  it("creates opportunities with provenance a person can audit", async () => {
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
    await ready();
    const result = await runEngineScan({ actorUserId: OWNER, orgId }, NOW);
    expect(result.created).toBeGreaterThanOrEqual(1);
    const opps = await listOpportunities({ actorUserId: OWNER, orgId });
    const ana = opps.find((o) => o.prospect.name === "Ana Diaz")!;
    expect(ana.vertical).toBe("roofing");
    const explanation = ana.explanation as { whyIdentified: string; whyRelevant: string; evidence: { source: string }[]; missingInformation: string[] };
    expect(explanation.whyIdentified).toMatch(/imported/);
    expect(explanation.evidence[0]!.source).toBe("NOAA SPC local storm report");
    expect(explanation.missingInformation.join(" ")).toMatch(/no information about the condition/i);
  });

  it("writes the §9/§12/§13 qualification onto every scanned opportunity", async () => {
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
    await ready();
    await runEngineScan({ actorUserId: OWNER, orgId }, NOW);
    const opps = await listOpportunities({ actorUserId: OWNER, orgId });
    expect(opps.length).toBeGreaterThanOrEqual(1);
    for (const o of opps) {
      const q = readQualification(o.explanation);
      expect(q, `opportunity ${o.prospect.name} has a qualification`).not.toBeNull();
      expect(q!.dims.priority).toBeGreaterThanOrEqual(1);
      expect(q!.dims.priority).toBeLessThanOrEqual(10);
      expect(q!.basis.length).toBe(2);
      // Imported prospects with no recorded engagement are never "hot".
      if (!o.prospect.email) expect(q!.temperature).not.toBe("hot");
      // §21: these prospects came from an imported list the engine scanned —
      // the demand is engine-generated, and the record says exactly that.
      expect(readAttributionOrigin(o.explanation)).toBe("generated");
    }
  });

  it("updates existing opportunities on rescan instead of duplicating them", async () => {
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
    await ready();
    const first = await runEngineScan({ actorUserId: OWNER, orgId }, NOW);
    const second = await runEngineScan({ actorUserId: OWNER, orgId }, NOW);
    expect(first.created).toBeGreaterThanOrEqual(1);
    expect(second.created).toBe(0);
    expect(second.updated).toBe(first.created);
  });

  it("audits every scan", async () => {
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
    await ready();
    await runEngineScan({ actorUserId: OWNER, orgId }, NOW);
    const actions = (await auditActions(orgId)).map((a) => a.action);
    expect(actions).toContain("lead_engine.scan");
  });

  it("refuses to scan while the lead_engine flag is off", async () => {
    await ready();
    await expect(runEngineScan({ actorUserId: OWNER, orgId })).rejects.toThrow(/turn on lead engine/i);
  });

  it("refuses viewers with a permission error", async () => {
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
    await ready();
    await expect(runEngineScan({ actorUserId: VIEWER, orgId })).rejects.toThrow(/permission/i);
  });

  it("stops when the global pause switch is on", async () => {
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
    await ready();
    await setAgentsPaused({ actorUserId: OWNER, orgId, paused: true });
    await expect(runEngineScan({ actorUserId: OWNER, orgId })).rejects.toSatisfy(
      (e: unknown) => e instanceof AppError && e.code === "CONFLICT" && /paused/i.test(e.message),
    );
  });

  it("refuses to scan before a person reviews the business profile", async () => {
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
    await saveBusinessProfile({ actorUserId: OWNER, orgId, profile: PROFILE });
    await expect(runEngineScan({ actorUserId: OWNER, orgId })).rejects.toSatisfy(
      (e: unknown) => e instanceof AppError && e.code === "CONFLICT" && /review/i.test(e.message),
    );
  });

  it("the live database refuses a non-storm vertical until proposed 0046 lands", async () => {
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
    await saveEngineConfig({ actorUserId: OWNER, orgId, packId: "auto_glass", enabledSources: ["storms"], seasonality: true });
    await ready();
    // The opportunities_vertical_check still only allows 'roofing'; the insert fails loudly.
    await expect(runEngineScan({ actorUserId: OWNER, orgId }, NOW)).rejects.toThrow(/opportunities/);
  });
});

describe("engine config", () => {
  it("defaults to roofing + storms, with the Starter monthly caps", async () => {
    const { config, caps } = await engineConfig({ actorUserId: OWNER, orgId });
    expect(config).toMatchObject({ packId: "roofing", enabledSources: ["storms"], seasonality: true });
    expect(caps.limits).toEqual({ signals: 500, leads: 50, intake: 200 });
    expect(caps.used).toEqual({ signals: 0, leads: 0, intake: 0 });
  });

  it("validates the pack id on save", async () => {
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
    await expect(saveEngineConfig({ actorUserId: OWNER, orgId, packId: "underwater_basket_weaving", enabledSources: [], seasonality: true })).rejects.toSatisfy(
      (e: unknown) => e instanceof AppError && e.code === "VALIDATION",
    );
  });

  it("is manager-only to save", async () => {
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
    await expect(saveEngineConfig({ actorUserId: MEMBER, orgId, packId: "roofing", enabledSources: ["storms"], seasonality: true })).rejects.toThrow(
      /permission/i,
    );
    const saved = await saveEngineConfig({ actorUserId: OWNER, orgId, packId: "solar", enabledSources: ["storms", "solar"], seasonality: false });
    expect(saved).toMatchObject({ packId: "solar", enabledSources: ["storms", "solar"], seasonality: false });
  });
});
