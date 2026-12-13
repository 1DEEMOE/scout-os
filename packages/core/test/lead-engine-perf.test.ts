import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { opportunities, withTenant } from "@wos/db";
import {
  configureEngine,
  createOrg,
  engineCapStatus,
  importProspects,
  MockLedger,
  MockModelProvider,
  mockTools,
  ModelRouter,
  operatorSetPlan,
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

const OWNER = "perf-owner";
let orgId: string;

// Fixed "now" so the lookback window always covers the uploaded storm day.
const NOW = new Date("2026-12-08T12:00:00Z");
const REPORT_DAY = "2026-12-07";

const PROFILE = {
  vertical: "roofing",
  services: ["Roof inspection"],
  idealCustomer: "Homeowners",
  serviceArea: { states: ["TX"], counties: [{ state: "TX", county: "Dallas County" }], center: null },
  settings: { radiusMiles: 10, lookbackDays: 30, minScore: 30 },
};

/** Deterministic grid of prospects inside Dallas County, all near the hail swath. */
function prospectsCsv(n: number): string {
  const rows = ["name,email,address,city,county,state,zip,lat,lon"];
  for (let i = 0; i < n; i++) {
    // ~0.09° spread around Richardson: everyone is within ~7 miles of a report.
    const lat = 32.95 + ((i % 45) - 22) * 0.004;
    const lon = -96.76 + ((Math.floor(i / 45) % 45) - 22) * 0.004;
    rows.push(`Perf Prospect ${i},perf${i}@example.test,${i + 1} Load Ave,Richardson,Dallas,TX,75080,${lat.toFixed(4)},${lon.toFixed(4)}`);
  }
  return rows.join("\n");
}

/** Hail reports scattered across the same grid. */
function spcCsv(n: number): string {
  const rows = ["Time,Size,Location,County,State,Lat,Lon,Comments"];
  for (let i = 0; i < n; i++) {
    const lat = 32.95 + ((i % 13) - 6) * 0.012;
    const lon = -96.76 + ((Math.floor(i / 13) % 13) - 6) * 0.012;
    rows.push(`2105,175,Load Swath ${i},Dallas,TX,${lat.toFixed(4)},${lon.toFixed(4)},Golf ball size hail. (PERF)`);
  }
  return rows.join("\n");
}

async function ready(plan: "starter" | "scout_pro") {
  await operatorSetPlan(orgId, plan, "perf test");
  await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
  await saveBusinessProfile({ actorUserId: OWNER, orgId, profile: PROFILE });
  await reviewBusinessProfile({ actorUserId: OWNER, orgId });
  await saveEngineConfig({ actorUserId: OWNER, orgId, packId: "roofing", enabledSources: ["storms"], seasonality: true });
}

beforeEach(async () => {
  await resetDb();
  await seedUser(OWNER, `${OWNER}@example.test`);
  configureEngine({
    router: new ModelRouter([new MockModelProvider(() => ({}))], "mock"),
    tools: new ToolRegistry().register(...mockTools(new MockLedger()), ...scoutTools()),
    retryBaseSeconds: 1,
  });
  orgId = (await createOrg({ actorUserId: OWNER, name: "Perf Co" })).orgId;
});

afterAll(async () => {
  await stopBoss();
});

describe("scan under load", () => {
  it("Pro: 2,000 prospects × 150 signals scan in budget, stop exactly at the opportunity quota, and never duplicate", async () => {
    await ready("scout_pro");
    const imp = await importProspects({ actorUserId: OWNER, orgId, csv: prospectsCsv(2000), label: "Perf list", usageRights: "Synthetic perf data.", attest: true });
    expect(imp.added).toBe(2000);
    await uploadStormReports({ actorUserId: OWNER, orgId, csv: spcCsv(150), reportDay: REPORT_DAY });

    const t0 = Date.now();
    const scan = await runEngineScan({ actorUserId: OWNER, orgId }, NOW);
    const firstMs = Date.now() - t0;
    console.log(`[perf] pro scan: ${firstMs}ms for examined=${scan.examined} created=${scan.created}`);

    expect(scan.examined).toBe(2000);
    expect(scan.created).toBe(500); // the plan's scout.opportunities quota, exactly
    expect(scan.stoppedByQuota).toBe(true);
    expect(scan.stoppedByCap).toBe(false); // Pro's monthly lead cap (1000) was not the brake
    // Generous ceiling: catches pathological N+1/O(n²) regressions, not noise.
    expect(firstMs).toBeLessThan(60_000);

    // A second scan updates the same 500 and creates nothing new.
    const again = await runEngineScan({ actorUserId: OWNER, orgId }, NOW);
    expect(again.created).toBe(0);
    expect(again.updated).toBe(500);
    const count = await withTenant(orgId, (tx) => tx.select({ id: opportunities.id }).from(opportunities));
    expect(count).toHaveLength(500);
  }, 120_000);

  it("Starter: the $49 plan's monthly lead cap stops the scan cleanly at 50", async () => {
    await ready("starter");
    const imp = await importProspects({ actorUserId: OWNER, orgId, csv: prospectsCsv(200), label: "Perf list", usageRights: "Synthetic perf data.", attest: true });
    expect(imp.added).toBe(200);
    await uploadStormReports({ actorUserId: OWNER, orgId, csv: spcCsv(20), reportDay: REPORT_DAY });

    const t0 = Date.now();
    const scan = await runEngineScan({ actorUserId: OWNER, orgId }, NOW);
    console.log(`[perf] starter scan: ${Date.now() - t0}ms for examined=${scan.examined} created=${scan.created}`);

    expect(scan.examined).toBe(200);
    expect(scan.created).toBe(50); // Starter monthly lead cap, exactly
    expect(scan.stoppedByCap).toBe(true);
    expect(scan.stoppedByQuota).toBe(false);

    const status = await withTenant(orgId, (tx) => engineCapStatus(tx, orgId, NOW));
    expect(status.used.leads).toBe(50);
    expect(status.limits?.leads).toBe(50);

    // The cap keeps holding: a rescan updates what exists and creates nothing.
    const again = await runEngineScan({ actorUserId: OWNER, orgId }, NOW);
    expect(again.created).toBe(0);
    expect(again.updated).toBe(50);
  }, 120_000);
});
