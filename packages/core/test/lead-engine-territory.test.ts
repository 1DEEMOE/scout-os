import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  AppError,
  campaignDetail,
  campaignMailerCsv,
  campaignRoute,
  configureEngine,
  createCampaign,
  createOrg,
  getTerritoryDemand,
  importProspects,
  inviteMember,
  listCampaigns,
  MAILER_CSV_HEADER,
  MockLedger,
  MockModelProvider,
  mockTools,
  ModelRouter,
  reviewBusinessProfile,
  runEngineScan,
  saveBusinessProfile,
  saveEngineConfig,
  scoutTools,
  setFeatureFlag,
  stopBoss,
  ToolRegistry,
  uploadStormReports,
} from "../src/index";
import { resetDb, seedUser } from "../../db/test/helpers";
import { auditActions } from "./engine-helpers";

const OWNER = "t-owner";
const MEMBER = "t-member";
let orgId: string;
const NOW = new Date("2026-11-04T00:00:00Z");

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

async function ready(flags: string[] = ["lead_engine", "territory_map"]) {
  for (const flag of flags) await setFeatureFlag({ actorUserId: OWNER, orgId, flag: flag as "lead_engine", enabled: true });
  await saveBusinessProfile({ actorUserId: OWNER, orgId, profile: PROFILE });
  await reviewBusinessProfile({ actorUserId: OWNER, orgId });
  await uploadStormReports({ actorUserId: OWNER, orgId, csv: SPC, reportDay: "2026-11-01" });
  await importProspects({ actorUserId: OWNER, orgId, csv: PROSPECTS, label: "Past customers", usageRights: "Our own customer list from past jobs.", attest: true });
  await runEngineScan({ actorUserId: OWNER, orgId }, NOW);
}

beforeEach(async () => {
  await resetDb();
  for (const u of [OWNER, MEMBER]) await seedUser(u, `${u}@example.test`);
  configureEngine({
    router: new ModelRouter([new MockModelProvider(() => ({}))], "mock"),
    tools: new ToolRegistry().register(...mockTools(new MockLedger()), ...scoutTools()),
    retryBaseSeconds: 1,
  });
  orgId = (await createOrg({ actorUserId: OWNER, name: "Territory Co" })).orgId;
  await inviteMember({ actorUserId: OWNER, orgId, email: `${MEMBER}@example.test`, role: "member" });
});

afterAll(async () => {
  await stopBoss();
});

describe("territory demand", () => {
  it("groups leads and signals into county cells with 0–100 demand", async () => {
    await ready();
    const cells = await getTerritoryDemand({ actorUserId: OWNER, orgId }, NOW);
    const dallas = cells.find((c) => c.key === "TX|DALLAS")!;
    expect(dallas).toBeDefined();
    expect(dallas.label).toBe("Dallas County, TX"); // never "Dallas County County, TX"
    expect(dallas.leads).toBeGreaterThanOrEqual(1);
    expect(dallas.signals).toBeGreaterThanOrEqual(1);
    for (const c of cells) {
      expect(c.demand).toBeGreaterThanOrEqual(0);
      expect(c.demand).toBeLessThanOrEqual(100);
      expect(c.top.length).toBeLessThanOrEqual(3);
    }
  });

  it("turning seasonality off changes demand (the season multiplier is real)", async () => {
    await ready();
    const on = (await getTerritoryDemand({ actorUserId: OWNER, orgId }, NOW)).find((c) => c.key === "TX|DALLAS")!;
    await saveEngineConfig({ actorUserId: OWNER, orgId, packId: "roofing", enabledSources: ["storms"], seasonality: false });
    const off = (await getTerritoryDemand({ actorUserId: OWNER, orgId }, NOW)).find((c) => c.key === "TX|DALLAS")!;
    // Roofing's multiplier for the current month is not 1, so the cells differ.
    expect(off.demand).not.toBe(on.demand);
  });

  it("requires the territory_map flag", async () => {
    await ready(["lead_engine"]);
    await expect(getTerritoryDemand({ actorUserId: OWNER, orgId })).rejects.toThrow(/territory map/i);
  });
});

describe("campaigns", () => {
  it("snapshots the top leads of the chosen cells and audits the export", async () => {
    await ready();
    const created = await createCampaign({ actorUserId: OWNER, orgId, name: "Dallas push", cells: ["TX|DALLAS"] }, NOW);
    expect(created.leads).toBeGreaterThanOrEqual(1);
    const detail = await campaignDetail({ actorUserId: OWNER, orgId, campaignId: created.id });
    expect(detail.campaign.name).toBe("Dallas push");
    expect(detail.leads[0]).toMatchObject({ name: expect.any(String), score: expect.any(Number) });
    expect(detail.leads[0]!.why.length).toBeGreaterThan(10);

    const route = await campaignRoute({ actorUserId: OWNER, orgId, campaignId: created.id });
    expect(route.stops.map((s) => s.stop)).toEqual(route.stops.map((_, i) => i + 1));

    const mailer = await campaignMailerCsv({ actorUserId: OWNER, orgId, campaignId: created.id });
    const lines = mailer.csv.split("\n");
    expect(lines[0]).toBe(MAILER_CSV_HEADER.map((h) => `"${h}"`).join(","));
    expect(lines.length).toBe(1 + detail.leads.length);
    for (const field of lines[1]!.split(/,(?=")/)) expect(field).toMatch(/^".*"$/);

    const actions = (await auditActions(orgId)).map((a) => a.action);
    expect(actions).toContain("lead_engine.campaign.create");
    expect(actions).toContain("lead_engine.campaign.mailer");
    const list = await listCampaigns({ actorUserId: MEMBER, orgId });
    expect(list.map((c) => c.id)).toContain(created.id);
  });

  it("is manager-only to create and export", async () => {
    await ready();
    await expect(createCampaign({ actorUserId: MEMBER, orgId, name: "Nope", cells: ["TX|DALLAS"] })).rejects.toThrow(/permission/i);
    const created = await createCampaign({ actorUserId: OWNER, orgId, name: "Dallas push", cells: ["TX|DALLAS"] }, NOW);
    await expect(campaignMailerCsv({ actorUserId: MEMBER, orgId, campaignId: created.id })).rejects.toThrow(/permission/i);
  });

  it("refuses unknown cells and unknown campaigns plainly", async () => {
    await ready();
    await expect(createCampaign({ actorUserId: OWNER, orgId, name: "Ghost", cells: ["ZZ|NOWHERE"] })).rejects.toSatisfy(
      (e: unknown) => e instanceof AppError && e.code === "VALIDATION",
    );
    await expect(campaignDetail({ actorUserId: OWNER, orgId, campaignId: crypto.randomUUID() })).rejects.toSatisfy(
      (e: unknown) => e instanceof AppError && e.code === "NOT_FOUND",
    );
  });
});

describe("demo rows never count as demand (P1-3)", () => {
  it("excludes demo leads and signals from territory cells", async () => {
    const { adminQuery } = await import("../../db/test/helpers");
    await ready();
    const before = await getTerritoryDemand({ actorUserId: OWNER, orgId }, NOW);
    expect(before.some((c) => c.leads > 0)).toBe(true);
    await adminQuery("UPDATE opportunities SET demo = true");
    await adminQuery("UPDATE prospects SET demo = true");
    await adminQuery("UPDATE signal_observations SET demo = true");
    const after = await getTerritoryDemand({ actorUserId: OWNER, orgId }, NOW);
    expect(after.every((c) => c.leads === 0 && c.signals === 0 && c.top.length === 0)).toBe(true);
  });
});
