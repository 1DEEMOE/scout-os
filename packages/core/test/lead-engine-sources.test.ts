import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  AppError,
  broadbandSource,
  configureEngine,
  createOrg,
  inviteMember,
  LEAD_SOURCES,
  leadSource,
  MockLedger,
  MockModelProvider,
  mockTools,
  ModelRouter,
  normalizeBroadbandRows,
  normalizePermitRows,
  normalizeSolarFit,
  permitRef,
  permitsSource,
  pestPressureBatch,
  pestPressureIndex,
  pestSource,
  reactivationSource,
  reviewBusinessProfile,
  saveBusinessProfile,
  scoutTools,
  setFeatureFlag,
  solarSource,
  stopBoss,
  stormsSource,
  syncEngineSource,
  ToolRegistry,
} from "../src/index";
import { resetDb, seedUser } from "../../db/test/helpers";

const OWNER = "src-owner";
const MEMBER = "src-member";
let orgId: string;

const PROFILE = {
  vertical: "roofing",
  services: ["Roof inspection"],
  idealCustomer: "Homeowners",
  serviceArea: { states: ["TX"], counties: [{ state: "TX", county: "Dallas County" }], center: null },
  settings: { radiusMiles: 10, lookbackDays: 30, minScore: 30 },
};

async function profileReviewed() {
  await saveBusinessProfile({ actorUserId: OWNER, orgId, profile: PROFILE });
  await reviewBusinessProfile({ actorUserId: OWNER, orgId });
}

beforeEach(async () => {
  await resetDb();
  for (const u of [OWNER, MEMBER]) await seedUser(u, `${u}@example.test`);
  configureEngine({
    router: new ModelRouter([new MockModelProvider(() => ({}))], "mock"),
    tools: new ToolRegistry().register(...mockTools(new MockLedger()), ...scoutTools()),
    retryBaseSeconds: 1,
  });
  delete process.env.WOS_PERMITS_FEED_URL;
  delete process.env.WOS_SOLAR_DATA_URL;
  delete process.env.WOS_BROADBAND_DATA_URL;
  orgId = (await createOrg({ actorUserId: OWNER, name: "Source Co" })).orgId;
  await inviteMember({ actorUserId: OWNER, orgId, email: `${MEMBER}@example.test`, role: "member" });
});

afterAll(async () => {
  await stopBoss();
});

describe("source registry", () => {
  it("registers six sources in display order, storms first", () => {
    expect(LEAD_SOURCES.map((s) => s.id)).toEqual(["storms", "permits", "pest", "solar", "broadband", "reactivation"]);
    expect(leadSource("solar")?.id).toBe("solar");
    expect(leadSource("nope")).toBeNull();
  });

  it("gates storms on the engine flag and every other source on its own flag", () => {
    expect(stormsSource.flag).toBeNull();
    expect(permitsSource.flag).toBe("lead_src_permits");
    expect(pestSource.flag).toBe("lead_src_pest");
    expect(solarSource.flag).toBe("lead_src_solar");
    expect(broadbandSource.flag).toBe("lead_src_broadband");
    expect(reactivationSource.flag).toBe("lead_src_reactivation");
  });

  it("storms stays quiet in mock mode (no network, no rows)", async () => {
    const batch = await stormsSource.fetch({ state: "TX", county: "", label: "TX" }, new Date());
    expect(batch).toEqual({ signals: [], rejected: [] });
  });
});

describe("permits adapter", () => {
  it("is unavailable until the operator sets a feed URL, and says why", () => {
    expect(permitsSource.isAvailable()).toBe(false);
    expect(permitsSource.disabledReason()).toMatch(/WOS_PERMITS_FEED_URL/);
    process.env.WOS_PERMITS_FEED_URL = "https://permits.example.test/feed";
    expect(permitsSource.isAvailable()).toBe(true);
    expect(permitsSource.disabledReason()).toBeNull();
  });

  it("gives the same permit the same reference (re-syncs dedupe)", () => {
    const row = { permitId: "P-1", address: "1 Elm St", county: "Dallas", state: "TX", issuedAt: "2026-11-01", workType: "roof", lat: null, lon: null };
    expect(permitRef(row)).toBe(permitRef(row));
    expect(permitRef(row)).toMatch(/^permit:[0-9a-f]{32}$/);
    expect(permitRef({ ...row, permitId: "P-2" })).not.toBe(permitRef(row));
  });

  it("normalizes good rows and refuses bad states and bad dates with plain reasons", () => {
    const { signals, rejected } = normalizePermitRows(
      [
        { permitId: "P-1", address: "1 Elm St", county: "Dallas County", state: "TX", issuedAt: "2026-11-01", workType: "reroof", lat: 32.9, lon: -96.7 },
        { permitId: "P-2", address: "2 Oak St", county: "Dallas", state: "Texas", issuedAt: "2026-11-01", workType: "reroof", lat: null, lon: null },
        { permitId: "P-3", address: "3 Pine St", county: "Dallas", state: "TX", issuedAt: "not a date", workType: "reroof", lat: null, lon: null },
      ],
      "TX|",
    );
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({ kind: "permit", county: "Dallas", state: "TX", lat: 32.9 });
    expect(rejected.map((r) => r.ref)).toEqual(["P-2", "P-3"]);
    expect(rejected[0]!.reason).toMatch(/two-letter/);
  });
});

describe("pest adapter", () => {
  it("peaks in summer, bottoms in winter, and stays inside 0.5–1.5", () => {
    for (let m = 0; m < 12; m++) {
      const v = pestPressureIndex(m);
      expect(v).toBeGreaterThanOrEqual(0.5);
      expect(v).toBeLessThanOrEqual(1.5);
    }
    expect(pestPressureIndex(5)).toBe(1.5); // June
    expect(pestPressureIndex(0)).toBe(0.6); // January
  });

  it("emits one state-wide monthly signal with a stable reference", () => {
    const now = new Date("2026-06-15T12:00:00Z");
    const { signals } = pestPressureBatch("TX", now);
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({ kind: "pest_pressure", state: "TX", county: "", externalRef: "pest:2026-06:TX" });
    expect(pestPressureBatch("TX", now).signals[0]!.externalRef).toBe(signals[0]!.externalRef);
  });
});

describe("solar and broadband adapters", () => {
  it("normalizes solar rows inside 0–10 GHI and refuses the rest", () => {
    const { signals, rejected } = normalizeSolarFit([
      { county: "Dallas County", state: "TX", avgGHI: 5.2 },
      { county: "Nowhere", state: "Texas", avgGHI: 5 },
      { county: "Sunny", state: "AZ", avgGHI: 11 },
    ]);
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({ kind: "solar_fit", county: "Dallas", state: "TX", externalRef: "solar:TX:dallas" });
    expect(rejected).toHaveLength(2);
  });

  it("normalizes broadband rows inside 0–100% and refuses the rest", () => {
    const { signals, rejected } = normalizeBroadbandRows([
      { county: "Dallas", state: "TX", underservedPct: 34 },
      { county: "Broken", state: "TX", underservedPct: 101 },
    ]);
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({ kind: "broadband_gap", externalRef: "broadband:TX:dallas" });
    expect(rejected[0]!.reason).toMatch(/0–100/);
  });

  it("both stay unavailable until their data URL is set", () => {
    expect(solarSource.isAvailable()).toBe(false);
    expect(broadbandSource.isAvailable()).toBe(false);
    expect(solarSource.disabledReason()).toMatch(/WOS_SOLAR_DATA_URL/);
    expect(broadbandSource.disabledReason()).toMatch(/WOS_BROADBAND_DATA_URL/);
  });
});

describe("reactivation adapter", () => {
  it("stores under crm_contacts and targets the org's own records", () => {
    expect(reactivationSource.dbKind).toBe("crm_contacts");
    expect(reactivationSource.fetchTargets({ states: ["TX"], counties: [] })).toHaveLength(1);
    expect(reactivationSource.fetchTargets({ states: [], counties: [] })).toHaveLength(0);
  });
});

describe("sync gates", () => {
  it("is manager-only", async () => {
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
    await profileReviewed();
    await expect(syncEngineSource({ actorUserId: MEMBER, orgId, sourceId: "pest" })).rejects.toThrow(/permission/i);
  });

  it("refuses a source whose own flag is off", async () => {
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
    await profileReviewed();
    await expect(syncEngineSource({ actorUserId: OWNER, orgId, sourceId: "pest" })).rejects.toThrow(/seasonal pest pressure/i);
  });

  it("refuses a source whose feed is not configured, with the operator's next step", async () => {
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_src_permits", enabled: true });
    await profileReviewed();
    await expect(syncEngineSource({ actorUserId: OWNER, orgId, sourceId: "permits" })).rejects.toSatisfy(
      (e: unknown) => e instanceof AppError && e.code === "CONFLICT" && /WOS_PERMITS_FEED_URL/.test(e.message),
    );
  });

  it("storms sync is a quiet no-op in mock mode", async () => {
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
    await profileReviewed();
    const r = await syncEngineSource({ actorUserId: OWNER, orgId, sourceId: "storms" });
    expect(r).toMatchObject({ sourceId: "storms", quiet: true, added: 0 });
  });

  it("a non-storm source kind is refused loudly by the live database until proposed 0046 lands", async () => {
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_src_pest", enabled: true });
    await profileReviewed();
    await expect(syncEngineSource({ actorUserId: OWNER, orgId, sourceId: "pest" })).rejects.toThrow(/intelligence_sources/);
  });
});
