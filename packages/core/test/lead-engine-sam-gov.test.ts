import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  AppError,
  configureEngine,
  createOrg,
  inviteMember,
  MockLedger,
  MockModelProvider,
  mockTools,
  ModelRouter,
  normalizeSamNotices,
  reviewBusinessProfile,
  samGovSource,
  samQueryUrl,
  saveBusinessProfile,
  scoutTools,
  setFeatureFlag,
  stopBoss,
  syncEngineSource,
  ToolRegistry,
} from "../src/index";
import { classifyDemand, type QualifyInput } from "../src/lead-engine/qualify";
import { resetDb, seedUser } from "../../db/test/helpers";

const OWNER = "sam-owner";
const MEMBER = "sam-member";
let orgId: string;

const PROFILE = {
  vertical: "roofing",
  services: ["Roof inspection"],
  idealCustomer: "Homeowners",
  serviceArea: { states: ["TX"], counties: [{ state: "TX", county: "Dallas County" }], center: null },
  settings: { radiusMiles: 10, lookbackDays: 30, minScore: 30 },
};

const QUALIFY_BASE: QualifyInput = {
  signalKinds: ["bid_notice"],
  engaged: false,
  canContact: false,
  suppressed: false,
  reliability: "import_with_coordinates",
  hasExactLocation: true,
  freshnessDays: 3,
  signalRelevanceRatio: 0.9,
};

const NOTICE = {
  noticeId: "abc123def456",
  title: "Roof repair, Building 12",
  solicitationNumber: "W52P1J-26-R-0042",
  postedDate: "2026-12-01",
  type: "Solicitation",
  responseDeadLine: "2026-12-20T17:00:00-05:00",
  naicsCode: "238160",
  fullParentPathName: "DEPT OF DEFENSE.DEPT OF THE ARMY",
  placeOfPerformance: { city: { name: "Killeen" }, state: { code: "TX" }, zip: "76540" },
};

beforeEach(async () => {
  await resetDb();
  for (const u of [OWNER, MEMBER]) await seedUser(u, `${u}@example.test`);
  configureEngine({
    router: new ModelRouter([new MockModelProvider(() => ({}))], "mock"),
    tools: new ToolRegistry().register(...mockTools(new MockLedger()), ...scoutTools()),
    retryBaseSeconds: 1,
  });
  orgId = (await createOrg({ actorUserId: OWNER, name: "Bids Co" })).orgId;
  await inviteMember({ actorUserId: OWNER, orgId, email: `${MEMBER}@example.test`, role: "member" });
  delete process.env.WOS_SAM_GOV_API_KEY;
});

afterAll(async () => {
  await stopBoss();
});

describe("SAM.gov bid-demand source (M26)", () => {
  it("is keyed and flag-gated: unavailable until the operator sets the public API key", () => {
    expect(samGovSource.flag).toBe("lead_src_sam");
    expect(samGovSource.kinds).toEqual(["bid_notice"]);
    expect(samGovSource.isAvailable()).toBe(false);
    expect(samGovSource.disabledReason()).toMatch(/WOS_SAM_GOV_API_KEY/);
    process.env.WOS_SAM_GOV_API_KEY = "test-key";
    expect(samGovSource.isAvailable()).toBe(true);
    expect(samGovSource.disabledReason()).toBeNull();
  });

  it("builds the public API query: MM/dd/yyyy window, state, demand notice types, one bounded page", () => {
    const url = samQueryUrl("k", "tx", new Date("2026-11-12T00:00:00Z"), new Date("2026-12-12T00:00:00Z"));
    const u = new URL(url);
    expect(u.hostname).toBe("api.sam.gov");
    expect(u.pathname).toBe("/opportunities/v2/search");
    expect(u.searchParams.get("api_key")).toBe("k");
    expect(u.searchParams.get("postedFrom")).toBe("11/12/2026");
    expect(u.searchParams.get("postedTo")).toBe("12/12/2026");
    expect(u.searchParams.get("ptype")).toBe("o,k,p,r"); // no awards: an award is demand already spent
    expect(u.searchParams.get("state")).toBe("TX");
    expect(u.searchParams.get("limit")).toBe("500");
  });

  it("normalizes notices honestly: good rows become bid signals, bad rows carry plain reasons", () => {
    const batch = normalizeSamNotices(
      [
        NOTICE,
        { ...NOTICE, noticeId: "no-state", placeOfPerformance: { city: { name: "Nowhere" } } },
        { ...NOTICE, noticeId: "bad-date", postedDate: "not a date" },
        { ...NOTICE, noticeId: "" },
        NOTICE, // duplicate notice id
      ],
    );
    expect(batch.signals).toHaveLength(1);
    expect(batch.signals[0]).toMatchObject({
      kind: "bid_notice",
      state: "TX",
      location: "Killeen, TX",
      externalRef: "sam:abc123def456",
    });
    expect(batch.signals[0]!.comments).toMatch(/Roof repair, Building 12 — Solicitation W52P1J-26-R-0042/);
    expect(batch.signals[0]!.comments).toMatch(/respond by 2026-12-20/);
    const reasons = batch.rejected.map((r) => r.reason).join("\n");
    expect(reasons).toMatch(/place-of-performance state/);
    expect(reasons).toMatch(/not a date/);
    expect(reasons).toMatch(/no notice id/);
    expect(reasons).toMatch(/duplicate notice/);
  });

  it("a posted solicitation is active commercial demand — and a directory listing is still never demand", () => {
    const r = classifyDemand({ ...QUALIFY_BASE });
    expect(r.class).toBe("active_commercial");
    expect(r.basis).toMatch(/not directed at you/i);
    // Their recorded contact inside the window still outranks the market signal.
    expect(classifyDemand({ ...QUALIFY_BASE, engaged: true }).class).toBe("direct_demand");
    // County-only, no exact location: the identity rule stays supreme even with a live solicitation.
    expect(classifyDemand({ ...QUALIFY_BASE, reliability: "import_county_only", hasExactLocation: false }).class).toBe("unverified");
    // Storm kinds are unchanged.
    expect(classifyDemand({ ...QUALIFY_BASE, signalKinds: ["hail"] }).class).toBe("emerging_demand");
  });

  it("sync is gated: member refused, flag named when off, env key named when missing, quiet in mock mode", async () => {
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
    await saveBusinessProfile({ actorUserId: OWNER, orgId, profile: PROFILE });
    await reviewBusinessProfile({ actorUserId: OWNER, orgId });
    await expect(syncEngineSource({ actorUserId: OWNER, orgId, sourceId: "sam_gov" })).rejects.toThrow(/federal contract opportunities/i);
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_src_sam", enabled: true });
    await expect(syncEngineSource({ actorUserId: MEMBER, orgId, sourceId: "sam_gov" })).rejects.toThrow(/permission/i);
    await expect(syncEngineSource({ actorUserId: OWNER, orgId, sourceId: "sam_gov" })).rejects.toSatisfy(
      (e: unknown) => e instanceof AppError && e.code === "CONFLICT" && /WOS_SAM_GOV_API_KEY/.test(e.message),
    );
    // Key set but mock mode: one bounded target, no network, nothing ingested.
    process.env.WOS_SAM_GOV_API_KEY = "test-key";
    const r = await syncEngineSource({ actorUserId: OWNER, orgId, sourceId: "sam_gov" });
    expect(r).toMatchObject({ sourceId: "sam_gov", targets: 1, quiet: true, added: 0, duplicates: 0, rejected: 0 });
  });
});
