import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  AppError,
  broadbandSource,
  configureEngine,
  createOrg,
  customFeedSource,
  inviteMember,
  isSocrataUrl,
  LEAD_SOURCES,
  leadPack,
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
  samGovSource,
  resolveSocrataFields,
  reviewBusinessProfile,
  saveBusinessProfile,
  saveEngineConfig,
  relevantSourcesForKinds,
  scoutTools,
  setFeatureFlag,
  socrataQueryUrl,
  socrataRowsToPermits,
  solarSource,
  sourceRegistryStatus,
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
  delete process.env.WOS_PERMITS_SOCRATA_FIELDS;
  delete process.env.WOS_SOLAR_DATA_URL;
  delete process.env.WOS_BROADBAND_DATA_URL;
  orgId = (await createOrg({ actorUserId: OWNER, name: "Source Co" })).orgId;
  await inviteMember({ actorUserId: OWNER, orgId, email: `${MEMBER}@example.test`, role: "member" });
});

afterAll(async () => {
  await stopBoss();
});

describe("source registry", () => {
  it("registers eight sources in display order, storms first", () => {
    expect(LEAD_SOURCES.map((s) => s.id)).toEqual(["storms", "permits", "pest", "solar", "broadband", "reactivation", "sam_gov", "custom_feed"]);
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
    expect(customFeedSource.flag).toBe("lead_src_custom");
    expect(samGovSource.flag).toBe("lead_src_sam");
  });

  it("storms stays quiet in mock mode (no network, no rows)", async () => {
    const batch = await stormsSource.fetch({ state: "TX", county: "", label: "TX" }, new Date());
    expect(batch).toEqual({ signals: [], rejected: [] });
  });

  it("every source documents freshness and coverage (§8 registry)", () => {
    for (const s of LEAD_SOURCES) {
      expect(s.freshness.length, `${s.id} freshness`).toBeGreaterThan(10);
      expect(s.coverage.length, `${s.id} coverage`).toBeGreaterThan(10);
    }
  });
});

describe("source registry status (§17)", () => {
  it("reports operational / needs_configuration / off per workspace", async () => {
    const rows = await sourceRegistryStatus({ actorUserId: OWNER, orgId });
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(rows).toHaveLength(8);

    // Flags all off by default → everything off.
    expect(byId.get("storms")!.status).toBe("off");

    // Engine flag on: storms is live (no env needed); env-gated sources still
    // report their missing key even with the engine flag on, because their own
    // flags are off — flag state is reported first.
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
    const on = new Map((await sourceRegistryStatus({ actorUserId: OWNER, orgId })).map((r) => [r.id, r]));
    expect(on.get("storms")!.status).toBe("operational");
    expect(on.get("permits")!.status).toBe("off");

    // Source flag on, env missing → needs_configuration with the key named.
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_src_permits", enabled: true });
    const cfg = new Map((await sourceRegistryStatus({ actorUserId: OWNER, orgId })).map((r) => [r.id, r]));
    expect(cfg.get("permits")!.status).toBe("needs_configuration");
    expect(cfg.get("permits")!.reason).toMatch(/WOS_PERMITS_FEED_URL/);

    // Env set → operational, with the full registry record attached.
    process.env.WOS_PERMITS_FEED_URL = "https://permits.example.test/feed";
    const live = new Map((await sourceRegistryStatus({ actorUserId: OWNER, orgId })).map((r) => [r.id, r]));
    expect(live.get("permits")!.status).toBe("operational");
    expect(live.get("permits")!.license.name).toMatch(/permit/i);
    expect(live.get("permits")!.freshness.length).toBeGreaterThan(10);
    expect(live.get("permits")!.coverage.length).toBeGreaterThan(10);
  });

  it("is role-checked and tenant-scoped", async () => {
    const OUT = "src-outsider";
    await seedUser(OUT, `${OUT}@example.test`);
    await expect(sourceRegistryStatus({ actorUserId: OUT, orgId })).rejects.toMatchObject({ code: "NOT_FOUND" });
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

describe("permits Socrata dialect (free open-data portals)", () => {
  it("recognizes Socrata resource URLs and rejects lookalikes", () => {
    expect(isSocrataUrl("https://www.dallasopendata.com/resource/e7gq-4sah.json")).toBe(true);
    expect(isSocrataUrl("https://data.cityofchicago.org/resource/r5ak-chtp.json?$limit=1")).toBe(true);
    expect(isSocrataUrl("https://permits.example.test/feed")).toBe(false);
    expect(isSocrataUrl("https://x.test/resources/abc.json")).toBe(false);
    expect(isSocrataUrl("https://x.test/resource/abc.jsonp")).toBe(false);
  });

  it("resolves fields from common aliases (Chicago-style row)", () => {
    const sample = {
      permit_number: "P-100",
      address: "1200 Main St",
      issue_date: "2026-11-01T00:00:00.000",
      work_description: "Reroof",
      latitude: "41.88",
      longitude: "-87.63",
    };
    expect(resolveSocrataFields(sample, undefined)).toEqual({
      permitId: "permit_number",
      address: "address",
      issuedAt: "issue_date",
      workType: "work_description",
      county: undefined,
      state: undefined,
      lat: "latitude",
      lon: "longitude",
    });
  });

  it("fails loudly when required fields cannot be found, and a broken env map fails loudly too", () => {
    const noDate = { permit_number: "P-1", address: "1 Elm St", work_type: "roof" };
    expect(resolveSocrataFields(noDate, undefined)).toBeNull();
    const sample = { permit_number: "P-1", address: "1 Elm St", issue_date: "2026-11-01", work_type: "roof" };
    expect(resolveSocrataFields(sample, "{not json")).toBeNull();
  });

  it("lets the operator override field names with WOS_PERMITS_SOCRATA_FIELDS", () => {
    const sample = { rec_id: "R-1", site_addr: "9 Oak St", issued_dt: "2026-11-01", scope: "reroof" };
    const map = resolveSocrataFields(
      sample,
      JSON.stringify({ permitId: "rec_id", address: "site_addr", issuedAt: "issued_dt", workType: "scope" }),
    );
    expect(map).toMatchObject({ permitId: "rec_id", address: "site_addr", issuedAt: "issued_dt", workType: "scope" });
  });

  it("maps rows to permits: nested location, target fallback, uppercased state", () => {
    const map = { permitId: "rec", address: "addr", issuedAt: "dt", workType: "work" };
    const target = { state: "TX", county: "Dallas", label: "TX permits" };
    const rows = socrataRowsToPermits(
      [
        { rec: "R-1", addr: "9 Elm St", dt: "2026-11-01T00:00:00.000", work: "ROOF", location: { latitude: "32.95", longitude: "-96.76" } },
        { rec: "R-2", addr: "10 Elm St", dt: "2026-11-02T00:00:00.000", work: "ROOF", st: "tx" },
      ],
      { ...map, state: "st" },
      target,
    );
    expect(rows[0]).toMatchObject({ permitId: "R-1", county: "Dallas", state: "TX", lat: 32.95, lon: -96.76 });
    expect(rows[1]).toMatchObject({ permitId: "R-2", state: "TX", lat: null, lon: null });
    const fallback = socrataRowsToPermits([{ rec: "R-3", addr: "11 Elm St", dt: "2026-11-03", work: "ROOF" }], map, target);
    expect(fallback[0]).toMatchObject({ county: "Dallas", state: "TX" });
  });

  it("builds a SoQL query for recent rows with the biggest keyless page", () => {
    const url = socrataQueryUrl("https://www.dallasopendata.com/resource/e7gq-4sah.json", "issue_date", new Date("2026-11-11T12:00:00Z"));
    expect(url.startsWith("https://www.dallasopendata.com/resource/e7gq-4sah.json?")).toBe(true);
    expect(decodeURIComponent(url)).toContain("$where=issue_date >= '2026-11-11'");
    expect(url).toContain("$limit=5000");
    const withQuery = socrataQueryUrl("https://x.test/resource/a.json?foo=1", "issued", new Date("2026-11-11T12:00:00Z"));
    expect(withQuery).toContain(".json?foo=1&$where=");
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

describe("per-trade source relevance (M24)", () => {
  it("maps each focus trade onto the sources its pack actually scores", () => {
    const ids = (packId: string) => relevantSourcesForKinds(leadPack(packId)!.signalKinds).map((s) => s.id).sort();
    expect(ids("roofing")).toEqual(["reactivation", "storms"]);
    expect(ids("auto_glass")).toEqual(["reactivation", "storms"]);
    expect(ids("plumbing")).toEqual(["permits", "reactivation"]);
    expect(ids("hvac")).toEqual(["reactivation", "storms"]);
    expect(ids("pest_control")).toEqual(["pest", "reactivation"]);
    expect(ids("solar")).toEqual(["reactivation", "solar"]);
    expect(ids("telecom")).toEqual(["broadband", "reactivation"]);
    // The generic pack scores everything.
    expect(ids("generic")).toHaveLength(7);
  });

  it("registry status says when a channel is not used by your trade", async () => {
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
    // Default pack is roofing: storms relevant, permits not.
    const roofingRows = await sourceRegistryStatus({ actorUserId: OWNER, orgId });
    const byId = new Map(roofingRows.map((r) => [r.id, r]));
    expect(byId.get("storms")!.relevant).toBe(true);
    expect(byId.get("permits")!.relevant).toBe(false);
    expect(byId.get("permits")!.reason).toMatch(/not used by your trade/i);
    // Switch the trade to plumbing: permits becomes relevant, storms not.
    await saveEngineConfig({ actorUserId: OWNER, orgId, packId: "plumbing", enabledSources: ["permits", "reactivation"], seasonality: true });
    const plumbingRows = await sourceRegistryStatus({ actorUserId: OWNER, orgId });
    const byId2 = new Map(plumbingRows.map((r) => [r.id, r]));
    expect(byId2.get("permits")!.relevant).toBe(true);
    expect(byId2.get("storms")!.relevant).toBe(false);
    expect(byId2.get("storms")!.reason).toMatch(/not used by your trade/i);
  });
});
