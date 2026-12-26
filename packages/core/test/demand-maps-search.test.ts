import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closePool } from "@wos/db";
import { AppError, callMapsSearch, createOrg, listContacts, listPipeline, mapsSearch, mapsSearchStatus, normalizeMapsResults, saveMapsBusiness, setFeatureFlag } from "../src/index";
import type { FetchLike } from "../src/demand/maps-search";
import { orgKeyOf, type SuppressionAuthority } from "../src/demand/suppression";
import { adminQuery, resetDb, seedUser } from "../../db/test/helpers";

// [S] Synthetic listings and a fake Firecrawl endpoint. No network, no real key.
const KEY = "fc-test-key-not-real";
// The source registry gates map listings (needs_policy_review). Tests of the flow inject an approval; the registry gate itself is tested separately.
const approved = { sourceCheck: () => ({ ok: true, reason: null }) };
const row = (n: number, extra: Record<string, unknown> = {}) => ({
  name: `Test Body Shop ${n}`, feature_id: `0x${n}:0x${n}`, place_id: `place-${n}`, categories: ["Auto body shop"], address: `${n} Main St, Smyrna, GA 30080`,
  latitude: 33.88, longitude: -84.51, phone: "(770) 555-0100", phone_e164: "+17705550100", website: `https://shop${n}.example/`, rating: 4.7, review_count: 120,
  business_status: "operational", maps_url: `https://maps.firecrawl.dev/place/${n}`, ...extra,
});
const ok = (rows: unknown[], credits = 10) => ({ status: 200, json: { success: true, data: { alexandria: [{ provider: "firecrawl-maps", capability: "businesses/search", data: { results: rows, has_more: false, dropped_outside_area: 0 } }], creditsCost: credits } } });
interface Call { url: string; auth: string; body: Record<string, unknown> }
const fake = (reply: () => { status: number; json: unknown }, calls: Call[] = []): FetchLike => async (url, init) => {
  calls.push({ url, auth: init.headers.authorization ?? "", body: JSON.parse(init.body) as Record<string, unknown> }); const r = reply(); return { status: r.status, json: async () => r.json };
};
const clear = (tenantId: string, suppressed: string[] = []): SuppressionAuthority => ({
  tenantId, adopted: async () => true, organization: async (o) => (suppressed.includes(o) ? "suppressed" : "no_record"), organizationWithContacts: async () => "no_record", contact: async () => "no_record",
});
const env = (extra: Record<string, string> = {}) => ({ WOS_FIRECRAWL_API_KEY: KEY, ...extra });
const expectCode = (p: Promise<unknown>, code: AppError["code"], msg?: RegExp) => expect(p).rejects.toSatisfy((e: unknown) => e instanceof AppError && e.code === code && (!msg || msg.test(e.message)));

describe("normalizeMapsResults", () => {
  it("keeps clean listings, drops closed and nameless ones, dedupes, and refuses non-web links", () => {
    const { businesses, droppedRows } = normalizeMapsResults([row(1), row(1), row(2, { business_status: "permanently_closed" }), row(3, { name: "" }), row(4, { website: "javascript:alert(1)", rating: 9 }), "junk"]);
    expect(businesses.map((b) => b.name)).toEqual(["Test Body Shop 1", "Test Body Shop 4"]);
    expect(droppedRows).toBe(3);
    expect(businesses[1]).toMatchObject({ website: null, rating: null, phone: "+17705550100" });
  });
});

describe("callMapsSearch", () => {
  it("sends only the search, with the key in the Authorization header", async () => {
    const calls: Call[] = [];
    const r = await callMapsSearch({ query: "auto body shop Smyrna GA", latitude: 33.88, longitude: -84.51, radiusKm: 12 }, { apiKey: KEY, fetch: fake(() => ok([row(1)]), calls) });
    expect(calls[0]!.url).toBe("https://api.firecrawl.dev/v2/scrape"); expect(calls[0]!.auth).toBe(`Bearer ${KEY}`);
    expect(calls[0]!.body).toEqual({ alexandria: { provider: "firecrawl-maps", capability: "businesses/search", options: { query: "auto body shop Smyrna GA", country: "us", limit: 20, include_opening_hours: false, latitude: 33.88, longitude: -84.51, radius_km: 12 } } });
    expect(r.creditsUsed).toBe(10); expect(Array.isArray(r.rows)).toBe(true);
  });
  it("maps provider failures to typed errors and surfaces a terms link without accepting anything", async () => {
    const cases: [{ status: number; json: unknown }, string][] = [
      [{ status: 401, json: {} }, "bad_key"], [{ status: 402, json: {} }, "out_of_credits"], [{ status: 403, json: { code: "paid_plan_required" } }, "paid_plan_required"],
      [{ status: 429, json: {} }, "rate_limited"], [{ status: 500, json: {} }, "provider_error"],
      [{ status: 200, json: { success: true, data: { alexandria: [{ error: { code: "not_found" } }] } } }, "not_found"],
      [{ status: 200, json: { success: true, data: { alexandria: [{ error: { code: "THIRD_PARTY_DATA_TERMS_REQUIRED", requiresAction: { url: "https://www.firecrawl.dev/app/terms/x" } } }] } } }, "terms_required"],
    ];
    for (const [reply, code] of cases) await expect(callMapsSearch({ query: "body shop Smyrna" }, { apiKey: KEY, fetch: fake(() => reply) })).rejects.toMatchObject({ code });
    await expect(callMapsSearch({ query: "x" }, { apiKey: KEY, fetch: fake(() => ({ status: 403, json: { code: "THIRD_PARTY_DATA_TERMS_REQUIRED", requiresAction: { url: "https://www.firecrawl.dev/app/terms/x" } } })) }))
      .rejects.toMatchObject({ code: "terms_required", actionUrl: "https://www.firecrawl.dev/app/terms/x" });
  });
});

let orgA = "", orgB = "";
afterAll(async () => { await closePool(); });
beforeEach(async () => {
  await resetDb();
  for (const [id, e] of [["owner", "owner@x.test"], ["member", "member@x.test"], ["viewer", "viewer@x.test"], ["other", "other@x.test"]] as const) await seedUser(id, e);
  orgA = (await createOrg({ actorUserId: "owner", name: "Maps Co" })).orgId;
  orgB = (await createOrg({ actorUserId: "other", name: "Other Co" })).orgId;
  for (const [u, r] of [["member", "member"], ["viewer", "viewer"]] as const) await adminQuery("INSERT INTO organization_members (tenant_id, user_id, role) VALUES ($1,$2,$3)", [orgA, u, r]);
});

describe("business map search", () => {
  it("is off until the workspace flag is on and the operator key is set", async () => {
    const deps = { ...approved, env: env(), fetch: fake(() => ok([row(1)])) };
    await expectCode(mapsSearch({ actorUserId: "owner", orgId: orgA, query: "auto body shop Smyrna GA", deps }), "VALIDATION", /off for this workspace/);
    expect((await mapsSearchStatus({ actorUserId: "owner", orgId: orgA, deps })).reason).toMatch(/Turn on/);
    await setFeatureFlag({ actorUserId: "owner", orgId: orgA, flag: "lead_src_maps", enabled: true });
    await expectCode(mapsSearch({ actorUserId: "owner", orgId: orgA, query: "auto body shop Smyrna GA", deps: { ...deps, env: {} } }), "VALIDATION", /WOS_FIRECRAWL_API_KEY/);
    expect((await mapsSearchStatus({ actorUserId: "owner", orgId: orgA, deps })).reason).toBeNull();
  });

  it("is staff only", async () => {
    await setFeatureFlag({ actorUserId: "owner", orgId: orgA, flag: "lead_src_maps", enabled: true });
    await expectCode(mapsSearch({ actorUserId: "viewer", orgId: orgA, query: "auto body shop Smyrna GA", deps: { ...approved, env: env(), fetch: fake(() => ok([row(1)])) } }), "FORBIDDEN");
    await expectCode(mapsSearch({ actorUserId: "other", orgId: orgA, query: "auto body shop Smyrna GA", deps: { ...approved, env: env(), fetch: fake(() => ok([row(1)])) } }), "NOT_FOUND"); // not a member: the workspace is invisible
  });

  it("searches, audits without the key, and saves a listing as one customer and one lead deal, once", async () => {
    await setFeatureFlag({ actorUserId: "owner", orgId: orgA, flag: "lead_src_maps", enabled: true });
    const r = await mapsSearch({ actorUserId: "member", orgId: orgA, query: "auto body shop Smyrna GA", deps: { ...approved, env: env(), fetch: fake(() => ok([row(1), row(2)])) } });
    expect(r.businesses).toHaveLength(2); expect(r.searchesToday).toBe(1); expect(r.creditsUsed).toBe(10);
    const audit = await adminQuery("SELECT action, metadata::text AS m FROM audit_events WHERE tenant_id = $1 AND action LIKE 'demand.maps.%'", [orgA]);
    expect(audit).toHaveLength(1); expect(String(audit[0]!.m)).not.toContain(KEY);

    const b = r.businesses[0]!;
    const s1 = await saveMapsBusiness({ actorUserId: "member", orgId: orgA, searchId: r.searchId, key: b.key, deps: { ...approved, authority: clear(orgA) } });
    expect(s1).toMatchObject({ saved: true, created: true, existingCustomer: false });
    const s2 = await saveMapsBusiness({ actorUserId: "member", orgId: orgA, searchId: r.searchId, key: b.key, deps: { ...approved, authority: clear(orgA) } });
    expect(s2).toMatchObject({ created: false, contactId: s1.contactId, dealId: s1.dealId });
    const contacts = await listContacts({ actorUserId: "owner", orgId: orgA });
    expect(contacts).toHaveLength(1); expect(contacts[0]).toMatchObject({ name: "Test Body Shop 1", email: null, phone: null });
    expect(await listPipeline({ actorUserId: "owner", orgId: orgA })).toHaveLength(1);
    const note = await adminQuery("SELECT content FROM memory_records WHERE tenant_id = $1 AND scope_ref LIKE 'note:%'", [orgA]);
    expect(String(note[0]!.content)).toMatch(/business map search \(Firecrawl map search\).*not permission to contact/i);
  });

  it("never trusts the browser: an unknown listing, an unknown search or another workspace's search is refused", async () => {
    await setFeatureFlag({ actorUserId: "owner", orgId: orgA, flag: "lead_src_maps", enabled: true });
    const r = await mapsSearch({ actorUserId: "owner", orgId: orgA, query: "auto body shop Smyrna GA", deps: { ...approved, env: env(), fetch: fake(() => ok([row(1)])) } });
    await expectCode(saveMapsBusiness({ actorUserId: "owner", orgId: orgA, searchId: r.searchId, key: "m_" + "0".repeat(24), deps: { ...approved, authority: clear(orgA) } }), "NOT_FOUND");
    await expectCode(saveMapsBusiness({ actorUserId: "owner", orgId: orgA, searchId: "00000000-0000-4000-8000-000000000000", key: r.businesses[0]!.key, deps: { ...approved, authority: clear(orgA) } }), "NOT_FOUND");
    await expectCode(saveMapsBusiness({ actorUserId: "other", orgId: orgB, searchId: r.searchId, key: r.businesses[0]!.key, deps: { ...approved, authority: clear(orgB) } }), "NOT_FOUND");
    await expectCode(saveMapsBusiness({ actorUserId: "owner", orgId: orgA, searchId: "not-a-uuid", key: "x" }), "VALIDATION");
  });

  it("a suppressed business is not saved", async () => {
    await setFeatureFlag({ actorUserId: "owner", orgId: orgA, flag: "lead_src_maps", enabled: true });
    const r = await mapsSearch({ actorUserId: "owner", orgId: orgA, query: "auto body shop Smyrna GA", deps: { ...approved, env: env(), fetch: fake(() => ok([row(1)])) } });
    await expectCode(saveMapsBusiness({ actorUserId: "owner", orgId: orgA, searchId: r.searchId, key: r.businesses[0]!.key, deps: { ...approved, authority: clear(orgA, [orgKeyOf("Test Body Shop 1")]) } }), "FORBIDDEN");
    expect(await listContacts({ actorUserId: "owner", orgId: orgA })).toHaveLength(0);
  });

  it("stops at the daily search limit, and a failed search does not count", async () => {
    await setFeatureFlag({ actorUserId: "owner", orgId: orgA, flag: "lead_src_maps", enabled: true });
    const lim = env({ WOS_FIRECRAWL_MAPS_DAILY_SEARCHES: "1" });
    await expectCode(mapsSearch({ actorUserId: "owner", orgId: orgA, query: "auto body shop Smyrna GA", deps: { ...approved, env: lim, fetch: fake(() => ({ status: 402, json: {} })) } }), "VALIDATION", /out of credits/);
    await mapsSearch({ actorUserId: "owner", orgId: orgA, query: "auto body shop Smyrna GA", deps: { ...approved, env: lim, fetch: fake(() => ok([row(1)])) } });
    await expectCode(mapsSearch({ actorUserId: "owner", orgId: orgA, query: "car dealership Smyrna GA", deps: { ...approved, env: lim, fetch: fake(() => ok([row(2)])) } }), "RATE_LIMITED");
  });

  it("refuses search text that is not a business type and place", async () => {
    await setFeatureFlag({ actorUserId: "owner", orgId: orgA, flag: "lead_src_maps", enabled: true });
    await expectCode(mapsSearch({ actorUserId: "owner", orgId: orgA, query: "<script>", deps: { ...approved, env: env(), fetch: fake(() => ok([])) } }), "VALIDATION");
  });
});
