import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closePool } from "@wos/db";
import { AppError, createOrg, mapsSearch, mapsSearchStatus, runMapsAutopilotPass, saveMapsAutopilot, saveMapsBusiness, setFeatureFlag } from "../src/index";
import { apifyInput, ApifyError, normalizeApifyPlaces, runApifyPlaces, type FetchLike } from "../src/demand/apify-places";
import { listingGate, normalizeMapsResults } from "../src/demand/maps-search";
import { checkSourceUse, getSource } from "../src/demand/sources";
import { getIntel } from "../src/demand/source-intel";
import { resetDb, seedUser } from "../../db/test/helpers";

// [S] Synthetic records shaped like the Actor's PUBLISHED example output (apify.com/compass/crawler-google-places, read 2026-12-26).
// They are not a recorded live response; no Apify run was made. Values are invented test businesses.
const TOKEN = "apify-test-token-not-real";
const place = (n: number, extra: Record<string, unknown> = {}) => ({
  title: `Test Collision ${n}`, placeId: `ChIJtest${n}`, fid: `0x${n}:0x${n}`, categoryName: "Auto body shop", categories: ["Auto body shop", "Auto painting"],
  address: `${n} Atlanta Rd SE, Smyrna, GA 30080`, location: { lat: 33.89, lng: -84.52 }, phone: "(770) 555-0199", phoneUnformatted: "+17705550199",
  website: `https://collision${n}.example/`, totalScore: 4.6, reviewsCount: 88, permanentlyClosed: false, temporarilyClosed: false, url: `https://www.google.com/maps/place/x${n}`, ...extra,
});
interface Call { method: string; url: string; auth: string; body: unknown }
function apify(script: { start?: number; statuses?: string[]; items?: unknown[]; usd?: number; failAt?: number }, calls: Call[]): FetchLike {
  let polls = 0; const statuses = script.statuses ?? ["SUCCEEDED"];
  return async (url, init) => {
    calls.push({ method: init.method, url, auth: init.headers.authorization ?? "", body: init.body ? JSON.parse(init.body) : undefined });
    const u = new URL(url);
    if (init.method === "POST" && u.pathname.endsWith("/runs")) return { status: script.start ?? 201, json: async () => ({ data: { id: "RUNabc123", status: "RUNNING", defaultDatasetId: "DSabc123", usageTotalUsd: 0 } }) };
    if (init.method === "GET" && u.pathname.startsWith("/v2/actor-runs/")) { const st = statuses[Math.min(polls++, statuses.length - 1)]!; return { status: 200, json: async () => ({ data: { id: "RUNabc123", status: st, defaultDatasetId: "DSabc123", usageTotalUsd: script.usd ?? 0.04 } }) }; }
    if (init.method === "POST" && u.pathname.endsWith("/abort")) return { status: 200, json: async () => ({ data: { status: "ABORTED" } }) };
    if (u.pathname.startsWith("/v2/datasets/")) return { status: 200, json: async () => script.items ?? [place(1)] };
    return { status: 404, json: async () => ({}) };
  };
}
const noSleep = async () => undefined;
const expectCode = (p: Promise<unknown>, code: AppError["code"], msg?: RegExp) => expect(p).rejects.toSatisfy((e: unknown) => e instanceof AppError && e.code === code && (!msg || msg.test(e.message)));

describe("source registry gate for map listings", () => {
  it("registers both providers as identifying sources that need policy review, so live use is refused", () => {
    for (const id of ["firecrawl_maps", "apify_google_places"]) {
      const s = getSource(id)!; expect(s).toMatchObject({ status: "needs_policy_review", tiers: ["D"], allowsStorage: false, allowsContact: false });
      expect(checkSourceUse(id, "live").ok).toBe(false); expect(getIntel(id)?.demandClass).toBe("identifying"); expect(getIntel(id)?.enforcementId).toBe(id);
    }
  });
  it("the gate checks mock mode first, then the registry, then the key", () => {
    expect(listingGate({ env: { WOS_MOCK_MODE: "1", WOS_FIRECRAWL_API_KEY: "k" }, sourceCheck: () => ({ ok: true, reason: null }) }).reason).toMatch(/Mock mode/);
    expect(listingGate({ env: { WOS_FIRECRAWL_API_KEY: "k" } }).reason).toMatch(/Not approved yet: .*license and terms review pending/);
    expect(listingGate({ env: {}, sourceCheck: () => ({ ok: true, reason: null }) }).reason).toMatch(/WOS_FIRECRAWL_API_KEY/);
    expect(listingGate({ env: { WOS_LISTING_PROVIDER: "apify_google_places" }, sourceCheck: () => ({ ok: true, reason: null }) })).toMatchObject({ provider: "apify_google_places", reason: expect.stringMatching(/WOS_APIFY_TOKEN/) });
    expect(listingGate({ env: { WOS_LISTING_PROVIDER: "something_else", WOS_FIRECRAWL_API_KEY: "k" }, sourceCheck: () => ({ ok: true, reason: null }) })).toEqual({ provider: "firecrawl_maps", reason: null });
  });
});

describe("Apify adapter", () => {
  it("sends one allowlisted Actor with every paid personal-data add-on off, and caps cost and items on the run itself", async () => {
    const calls: Call[] = [];
    const r = await runApifyPlaces({ query: "auto body shop", locality: "Smyrna, GA", maxPlaces: 500 }, { token: TOKEN, fetch: apify({}, calls), sleep: noSleep, maxRunUsd: 0.25 });
    const start = new URL(calls[0]!.url);
    expect(start.pathname).toBe("/v2/acts/compass~crawler-google-places/runs");
    expect(Object.fromEntries(start.searchParams)).toMatchObject({ maxTotalChargeUsd: "0.25", maxItems: "20", timeout: "180" });
    expect(calls[0]!.auth).toBe(`Bearer ${TOKEN}`); expect(calls.every((c) => !c.url.includes(TOKEN))).toBe(true);
    expect(calls[0]!.body).toEqual(apifyInput({ query: "auto body shop", locality: "Smyrna, GA", maxPlaces: 500 }));
    expect(calls[0]!.body).toMatchObject({ maxCrawledPlacesPerSearch: 20, skipClosedPlaces: true, scrapeContacts: false, maximumLeadsEnrichmentRecords: 0, scrapeSocialMediaProfiles: false, maxReviews: 0, maxImages: 0, scrapePlaceDetailPage: false });
    expect(r).toMatchObject({ runId: "RUNabc123", costUsd: 0.04, status: "SUCCEEDED" }); expect(r.items).toHaveLength(1);
    expect(new URL(calls.at(-1)!.url).searchParams.get("limit")).toBe("20");
  });
  it("aborts a run that is still going at the deadline, so it cannot keep spending", async () => {
    const calls: Call[] = [];
    await expect(runApifyPlaces({ query: "body shop" }, { token: TOKEN, fetch: apify({ statuses: ["RUNNING"] }, calls), sleep: noSleep, deadlineMs: 0 })).rejects.toMatchObject({ code: "run_timeout" });
    expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/abort"))).toBe(true);
  });
  it("maps failures to typed errors and never reads a dataset from a failed run", async () => {
    for (const [start, code] of [[401, "bad_key"], [402, "out_of_credits"], [429, "rate_limited"], [500, "provider_error"]] as const)
      await expect(runApifyPlaces({ query: "x y z" }, { token: TOKEN, fetch: apify({ start }, []), sleep: noSleep })).rejects.toMatchObject({ code });
    const calls: Call[] = [];
    await expect(runApifyPlaces({ query: "x y z" }, { token: TOKEN, fetch: apify({ statuses: ["FAILED"] }, calls), sleep: noSleep })).rejects.toBeInstanceOf(ApifyError);
    expect(calls.some((c) => c.url.includes("/datasets/"))).toBe(false);
  });
  it("normalizes like the Firecrawl provider, so one business gets one key through either provider", () => {
    const a = normalizeApifyPlaces([place(7), place(7), place(8, { permanentlyClosed: true }), place(9, { title: "" }), place(10, { website: "ftp://x", totalScore: 11 })]);
    expect(a.businesses.map((b) => b.name)).toEqual(["Test Collision 7", "Test Collision 10"]); expect(a.droppedRows).toBe(2);
    expect(a.businesses[1]).toMatchObject({ website: null, rating: null, phone: "+17705550199", categories: ["Auto body shop", "Auto painting"] });
    const f = normalizeMapsResults([{ name: "Test Collision 7", feature_id: "0x7:0x7", place_id: "p" }]);
    expect(a.businesses[0]!.key).toBe(f.businesses[0]!.key);
  });
});

let orgA = "";
afterAll(async () => { await closePool(); });
beforeEach(async () => {
  await resetDb(); await seedUser("owner", "owner@x.test");
  orgA = (await createOrg({ actorUserId: "owner", name: "Providers Co" })).orgId;
  await setFeatureFlag({ actorUserId: "owner", orgId: orgA, flag: "lead_src_maps", enabled: true });
});

describe("the services respect the registry", () => {
  it("with the registry as shipped, search, save and the autopilot all refuse and say why, without calling a provider", async () => {
    const calls: Call[] = []; const deps = { env: { WOS_FIRECRAWL_API_KEY: "k" }, fetch: (async () => { calls.push({} as Call); return { status: 500, json: async () => ({}) }; }) as never };
    expect((await mapsSearchStatus({ actorUserId: "owner", orgId: orgA, deps })).reason).toMatch(/Not approved yet/);
    await expectCode(mapsSearch({ actorUserId: "owner", orgId: orgA, query: "auto body shop Smyrna GA", deps }), "VALIDATION", /Not approved yet/);
    await saveMapsAutopilot({ actorUserId: "owner", orgId: orgA, enabled: true, research: false, queries: ["auto body shop Smyrna GA"] });
    expect(await runMapsAutopilotPass({ orgId: orgA, actorUserId: null, deps })).toMatchObject({ status: "not_configured", reason: expect.stringMatching(/Not approved yet/) });
    expect(calls).toHaveLength(0);
  });

  it("an approved Apify search runs end to end, records its dollar cost, and stops at the monthly dollar budget", async () => {
    const approved = { sourceCheck: () => ({ ok: true, reason: null }) };
    const env = { WOS_LISTING_PROVIDER: "apify_google_places", WOS_APIFY_TOKEN: TOKEN, WOS_APIFY_MAX_RUN_USD: "0.25", WOS_APIFY_MONTHLY_USD: "0.4" };
    const deps = { ...approved, env, apifyFetch: apify({ items: [place(1), place(2)], usd: 0.2 }, []), apifySleep: noSleep };
    const r = await mapsSearch({ actorUserId: "owner", orgId: orgA, query: "auto body shop Smyrna GA", deps });
    expect(r.businesses).toHaveLength(2); expect(r.notes[0]).toMatch(/Apify Google Maps search/);
    expect((await mapsSearchStatus({ actorUserId: "owner", orgId: orgA, deps })).usdThisMonth).toBe(0.2);
    await expectCode(mapsSearch({ actorUserId: "owner", orgId: orgA, query: "car dealer Smyrna GA", deps }), "QUOTA_EXCEEDED", /Apify budget/);
    // Saving is gated by the registry too: without approval it is refused even though the listing exists.
    await expectCode(saveMapsBusiness({ actorUserId: "owner", orgId: orgA, searchId: r.searchId, key: r.businesses[0]!.key }), "FORBIDDEN", /not approved/);
  });
});
