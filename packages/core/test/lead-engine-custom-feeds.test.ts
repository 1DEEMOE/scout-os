import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  AppError,
  configureEngine,
  createOrg,
  CUSTOM_FEED_MAX_PER_ORG,
  customFeedBatch,
  customFeedRef,
  deleteCustomFeed,
  inviteMember,
  listCustomFeeds,
  MockLedger,
  MockModelProvider,
  mockTools,
  ModelRouter,
  normalizeCustomFeedRows,
  reviewBusinessProfile,
  rowsFromPayload,
  saveBusinessProfile,
  saveCustomFeed,
  saveEngineConfig,
  scoutTools,
  setFeatureFlag,
  sourceRegistryStatus,
  stopBoss,
  syncEngineSource,
  ToolRegistry,
  type CustomFeedConfig,
} from "../src/index";
import { resetDb, seedUser } from "../../db/test/helpers";

const OWNER = "cf-owner";
const MEMBER = "cf-member";
let orgId: string;

const PROFILE = {
  vertical: "roofing",
  services: ["Roof inspection"],
  idealCustomer: "Homeowners",
  serviceArea: { states: ["TX"], counties: [{ state: "TX", county: "Dallas County" }], center: null },
  settings: { radiusMiles: 10, lookbackDays: 30, minScore: 30 },
};

function feedCfg(overrides: Partial<CustomFeedConfig> = {}): CustomFeedConfig {
  return {
    id: randomUUID(),
    name: "County permit feed",
    url: "https://data.county.example/permits.json",
    kind: "permit",
    fields: { ref: "permit_id", location: "address", state: "state", eventAt: "issued", county: "county" },
    licenseName: "County open data",
    usageRights: "Public open-data feed, free to reuse",
    attest: true,
    createdBy: OWNER,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

async function flagsOn() {
  await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
  await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_src_custom", enabled: true });
}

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
  orgId = (await createOrg({ actorUserId: OWNER, name: "Feeds Co" })).orgId;
  await inviteMember({ actorUserId: OWNER, orgId, email: `${MEMBER}@example.test`, role: "member" });
});

afterAll(async () => {
  await stopBoss();
});

describe("custom data feeds (M25)", () => {
  it("saves, lists and deletes a feed, staff can read, managers can write", async () => {
    await flagsOn();
    const saved = await saveCustomFeed({ actorUserId: OWNER, orgId, config: feedCfg() });
    const rows = await listCustomFeeds({ actorUserId: MEMBER, orgId });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: saved.id, name: "County permit feed", kind: "permit", licenseName: "County open data" });
    await deleteCustomFeed({ actorUserId: OWNER, orgId, feedId: saved.id });
    expect(await listCustomFeeds({ actorUserId: OWNER, orgId })).toHaveLength(0);
    await expect(deleteCustomFeed({ actorUserId: OWNER, orgId, feedId: saved.id })).rejects.toSatisfy(
      (e: unknown) => e instanceof AppError && e.code === "NOT_FOUND",
    );
  });

  it("is manager-only and gated behind both flags", async () => {
    await expect(saveCustomFeed({ actorUserId: OWNER, orgId, config: feedCfg() })).rejects.toThrow(/turn on lead engine/i);
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
    await expect(saveCustomFeed({ actorUserId: OWNER, orgId, config: feedCfg() })).rejects.toThrow(/your own data feeds/i);
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_src_custom", enabled: true });
    await expect(saveCustomFeed({ actorUserId: MEMBER, orgId, config: feedCfg() })).rejects.toThrow(/permission/i);
    await expect(deleteCustomFeed({ actorUserId: MEMBER, orgId, feedId: randomUUID() })).rejects.toThrow(/permission/i);
  });

  it("refuses unsafe URLs, junk kinds and missing attestation, plainly", async () => {
    await flagsOn();
    await expect(saveCustomFeed({ actorUserId: OWNER, orgId, config: feedCfg({ url: "http://data.county.example/feed.json" }) })).rejects.toSatisfy(
      (e: unknown) => e instanceof AppError && e.code === "VALIDATION" && /https/i.test(e.message),
    );
    await expect(saveCustomFeed({ actorUserId: OWNER, orgId, config: feedCfg({ url: "https://192.168.1.10/feed.json" }) })).rejects.toSatisfy(
      (e: unknown) => e instanceof AppError && e.code === "VALIDATION" && /private|loopback/i.test(e.message),
    );
    await expect(saveCustomFeed({ actorUserId: OWNER, orgId, config: feedCfg({ kind: "warp_drive" as never }) })).rejects.toSatisfy(
      (e: unknown) => e instanceof AppError && e.code === "VALIDATION",
    );
    await expect(saveCustomFeed({ actorUserId: OWNER, orgId, config: { ...feedCfg(), attest: false } })).rejects.toSatisfy(
      (e: unknown) => e instanceof AppError && e.code === "VALIDATION" && /right to use/i.test(e.message),
    );
    await expect(saveCustomFeed({ actorUserId: OWNER, orgId, config: feedCfg({ usageRights: "idk" }) })).rejects.toSatisfy(
      (e: unknown) => e instanceof AppError && e.code === "VALIDATION",
    );
  });

  it(`caps a workspace at ${CUSTOM_FEED_MAX_PER_ORG} feeds; updating one does not grow the count`, async () => {
    await flagsOn();
    const first = feedCfg();
    await saveCustomFeed({ actorUserId: OWNER, orgId, config: first });
    for (let i = 1; i < CUSTOM_FEED_MAX_PER_ORG; i++) await saveCustomFeed({ actorUserId: OWNER, orgId, config: feedCfg({ name: `Feed number ${i}` }) });
    await expect(saveCustomFeed({ actorUserId: OWNER, orgId, config: feedCfg({ name: "One feed too many" }) })).rejects.toSatisfy(
      (e: unknown) => e instanceof AppError && e.code === "QUOTA_EXCEEDED",
    );
    await saveCustomFeed({ actorUserId: OWNER, orgId, config: { ...first, name: "County permit feed v2" } });
    expect(await listCustomFeeds({ actorUserId: OWNER, orgId })).toHaveLength(CUSTOM_FEED_MAX_PER_ORG);
  });

  it("normalizes rows honestly: good rows score, bad rows carry plain reasons", () => {
    const feed = feedCfg();
    const batch = normalizeCustomFeedRows(
      [
        { permit_id: "p1", address: "1 Main St", state: "tx", issued: "2026-12-01", county: "Dallas County" },
        { permit_id: "p2", address: "2 Main St", state: "Texas", issued: "2026-12-01" },
        { permit_id: "p3", address: "3 Main St", state: "TX", issued: "not-a-date" },
        { permit_id: "p4", address: "", state: "TX", issued: "2026-12-01" },
        { permit_id: "p1", address: "1 Main St", state: "TX", issued: "2026-12-02" },
        "a string, not an object",
      ],
      feed,
    );
    expect(batch.signals).toHaveLength(1);
    expect(batch.signals[0]).toMatchObject({
      kind: "permit",
      state: "TX",
      county: "Dallas",
      location: "1 Main St",
      externalRef: customFeedRef(feed.id, "p1"),
    });
    const reasons = batch.rejected.map((r) => r.reason).join("\n");
    expect(reasons).toMatch(/two-letter/);
    expect(reasons).toMatch(/not a date/);
    expect(reasons).toMatch(/no place/);
    expect(reasons).toMatch(/duplicate id/);
    expect(reasons).toMatch(/not an object/);
  });

  it("falls back to a row hash when the id field is empty, and unwraps rowsPath", () => {
    const feed = feedCfg();
    const batch = normalizeCustomFeedRows([{ permit_id: "", address: "9 Main St", state: "TX", issued: "2026-12-01" }], feed);
    expect(batch.signals).toHaveLength(1);
    expect(batch.signals[0]!.externalRef.startsWith(`customfeed:${feed.id}:`)).toBe(true);
    expect(rowsFromPayload({ results: [{ a: 1 }] }, "results")).toEqual([{ a: 1 }]);
    expect(rowsFromPayload({ data: { items: [{ a: 2 }] } }, "data.items")).toEqual([{ a: 2 }]);
    expect(rowsFromPayload({ results: "nope" }, "results")).toEqual([]);
    expect(rowsFromPayload([{ a: 3 }])).toEqual([{ a: 3 }]);
  });

  it("fetches through the SSRF guard with an injectable fetch; mock mode stays quiet", async () => {
    const feed = feedCfg({ url: "https://data.county.example/feed.json" });
    // Mock mode (the test default) never touches the network.
    expect(await customFeedBatch(feed, new Date())).toEqual({ signals: [], rejected: [] });
    process.env.WOS_MOCK_MODE = "0";
    try {
      const ok = await customFeedBatch(
        feed,
        new Date(),
        async () => new Response(JSON.stringify([{ permit_id: "x1", address: "5 Main St", state: "TX", issued: "2026-12-05" }]), { status: 200 }),
      );
      expect(ok.signals).toHaveLength(1);
      expect(ok.signals[0]!.kind).toBe("permit");
      const down = await customFeedBatch(feed, new Date(), async () => new Response("down", { status: 503 }));
      expect(down.rejected[0]!.reason).toMatch(/503/);
      const junk = await customFeedBatch(feed, new Date(), async () => new Response("not json", { status: 200 }));
      expect(junk.rejected[0]!.reason).toMatch(/JSON/);
      // Even a hand-edited store row cannot reach a private host.
      const shady = await customFeedBatch(feedCfg({ url: "https://127.0.0.1/internal" }), new Date(), async () => new Response("[]", { status: 200 }));
      expect(shady.signals).toHaveLength(0);
      expect(shady.rejected[0]!.reason).toMatch(/private|loopback/i);
    } finally {
      process.env.WOS_MOCK_MODE = "1";
    }
  });

  it("syncs through the engine: gated, config-required, quiet in mock mode", async () => {
    await flagsOn();
    await profileReviewed();
    await expect(syncEngineSource({ actorUserId: MEMBER, orgId, sourceId: "custom_feed" })).rejects.toThrow(/permission/i);
    await expect(syncEngineSource({ actorUserId: OWNER, orgId, sourceId: "custom_feed" })).rejects.toThrow(/add a data feed/i);
    await saveCustomFeed({ actorUserId: OWNER, orgId, config: feedCfg() });
    const r = await syncEngineSource({ actorUserId: OWNER, orgId, sourceId: "custom_feed" });
    expect(r).toMatchObject({ sourceId: "custom_feed", targets: 1, quiet: true, added: 0 });
    // With the source flag off, the engine names the flag to turn on.
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_src_custom", enabled: false });
    await expect(syncEngineSource({ actorUserId: OWNER, orgId, sourceId: "custom_feed" })).rejects.toThrow(/your own data feeds/i);
  });

  it("registry status reflects the workspace's feeds and their relevance to the pack", async () => {
    await flagsOn();
    const rows = async () => new Map((await sourceRegistryStatus({ actorUserId: OWNER, orgId })).map((r) => [r.id, r]));
    // Flag on, nothing configured yet.
    expect((await rows()).get("custom_feed")).toMatchObject({ status: "needs_configuration", relevant: false, kinds: [] });
    expect((await rows()).get("custom_feed")!.reason).toMatch(/add a data feed/i);
    // A permit feed is irrelevant to the default roofing pack, honestly labelled.
    await saveCustomFeed({ actorUserId: OWNER, orgId, config: feedCfg() });
    expect((await rows()).get("custom_feed")).toMatchObject({ status: "operational", relevant: false, kinds: ["permit"] });
    expect((await rows()).get("custom_feed")!.reason).toMatch(/not used by your trade/i);
    // Switch the workspace to plumbing and the same feed becomes relevant.
    await saveEngineConfig({ actorUserId: OWNER, orgId, packId: "plumbing", enabledSources: ["storms"], seasonality: true });
    expect((await rows()).get("custom_feed")).toMatchObject({ status: "operational", relevant: true, kinds: ["permit"] });
    expect((await rows()).get("custom_feed")!.reason).toBeNull();
    // Flag off is off, whatever is configured.
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_src_custom", enabled: false });
    expect((await rows()).get("custom_feed")!.status).toBe("off");
  });
});
