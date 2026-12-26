import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closePool } from "@wos/db";
import { AppError, createOrg, getMapsAutopilot, listContacts, listPipeline, mapsSearch, runMapsAutopilotAllTenants, runMapsAutopilotPass, saveMapsAutopilot, setAgentsPaused, setFeatureFlag } from "../src/index";
import type { FetchLike } from "../src/demand/maps-search";
import type { Deps, HttpResponse } from "../src/discovery/research";
import { orgKeyOf, type SuppressionAuthority } from "../src/demand/suppression";
import { adminQuery, resetDb, seedUser } from "../../db/test/helpers";

// [S] Synthetic listings, a fake Firecrawl endpoint and fake business websites. No network, no real key.
const KEY = "fc-test-key-not-real";
// The source registry gates map listings (needs_policy_review). Tests of the flow inject an approval; the registry gate itself is tested separately.
const approved = { sourceCheck: () => ({ ok: true, reason: null }) };
const row = (n: number, extra: Record<string, unknown> = {}) => ({
  name: `Test Body Shop ${n}`, feature_id: `0x${n}:0x${n}`, place_id: `place-${n}`, categories: ["Auto body shop"], address: `${n} Main St, Smyrna, GA 30080`,
  latitude: 33.88, longitude: -84.51, phone_e164: "+17705550100", website: `https://shop${n}.example/`, rating: 4.7, review_count: 120, business_status: "operational", ...extra,
});
const ok = (rows: unknown[]) => ({ status: 200, json: { success: true, data: { alexandria: [{ data: { results: rows, has_more: false, dropped_outside_area: 0 } }], creditsCost: 10 } } });
const fake = (reply: () => { status: number; json: unknown }, calls: unknown[] = []): FetchLike => async (_u, init) => { calls.push(JSON.parse(init.body)); const r = reply(); return { status: r.status, json: async () => r.json }; };
const clear = (tenantId: string, suppressed: string[] = []): SuppressionAuthority => ({
  tenantId, adopted: async () => true, organization: async (o) => (suppressed.includes(o) ? "suppressed" : "no_record"), organizationWithContacts: async () => "no_record", contact: async () => "no_record",
});
const SITE = `<html><head><title>Shop</title></head><body><p>We repair collision damage for commercial fleets across Cobb County every week.</p><p>Fleet managers get priority scheduling and direct billing.</p></body></html>`;
const sites = (fetched: string[]): Deps => ({
  resolve: async () => ["93.184.216.34"], now: () => new Date("2026-12-26T12:00:00Z"), cache: new Map(),
  http: async (url): Promise<HttpResponse> => { fetched.push(url); const p = new URL(url).pathname;
    if (p === "/robots.txt") return { status: 404, headers: { "content-type": "text/plain" }, body: "", bytes: 0 };
    return p === "/" ? { status: 200, headers: { "content-type": "text/html" }, body: SITE, bytes: SITE.length } : { status: 404, headers: { "content-type": "text/html" }, body: "", bytes: 0 }; },
});
const expectCode = (p: Promise<unknown>, code: AppError["code"], msg?: RegExp) => expect(p).rejects.toSatisfy((e: unknown) => e instanceof AppError && e.code === code && (!msg || msg.test(e.message)));
const DAY = 86_400_000; const T0 = Date.parse("2026-12-26T15:00:00Z");

let orgA = "", orgB = "";
afterAll(async () => { await closePool(); });
beforeEach(async () => {
  await resetDb();
  for (const [id, e] of [["owner", "owner@x.test"], ["member", "member@x.test"], ["other", "other@x.test"]] as const) await seedUser(id, e);
  orgA = (await createOrg({ actorUserId: "owner", name: "Autopilot Co" })).orgId;
  orgB = (await createOrg({ actorUserId: "other", name: "Other Co" })).orgId;
  await adminQuery("INSERT INTO organization_members (tenant_id, user_id, role) VALUES ($1,$2,'member')", [orgA, "member"]);
});
const turnOn = async (queries = ["auto body shop Smyrna GA"]) => {
  await setFeatureFlag({ actorUserId: "owner", orgId: orgA, flag: "lead_src_maps", enabled: true });
  await saveMapsAutopilot({ actorUserId: "owner", orgId: orgA, enabled: true, research: true, queries });
};

describe("saving the autopilot", () => {
  it("is manager only, takes at most five real searches, and needs the flag before it can be switched on", async () => {
    await expectCode(saveMapsAutopilot({ actorUserId: "member", orgId: orgA, enabled: false, research: true, queries: ["body shop Smyrna GA"] }), "FORBIDDEN");
    await expectCode(saveMapsAutopilot({ actorUserId: "owner", orgId: orgA, enabled: true, research: true, queries: ["body shop Smyrna GA"] }), "VALIDATION", /Settings/);
    await setFeatureFlag({ actorUserId: "owner", orgId: orgA, flag: "lead_src_maps", enabled: true });
    await expectCode(saveMapsAutopilot({ actorUserId: "owner", orgId: orgA, enabled: true, research: true, queries: ["a1 x", "a2 x", "a3 x", "a4 x", "a5 x", "a6 x"] }), "VALIDATION", /up to 5/);
    await expectCode(saveMapsAutopilot({ actorUserId: "owner", orgId: orgA, enabled: true, research: true, queries: ["<script>"] }), "VALIDATION");
    await expectCode(saveMapsAutopilot({ actorUserId: "owner", orgId: orgA, enabled: true, research: true, queries: [] }), "VALIDATION", /at least one/);
    await saveMapsAutopilot({ actorUserId: "owner", orgId: orgA, enabled: true, research: true, queries: ["body shop Smyrna GA", "Body shop  Smyrna GA"] });
    const v = await getMapsAutopilot({ actorUserId: "member", orgId: orgA });
    expect(v).toMatchObject({ enabled: true, canEdit: false }); expect(v.searches.map((s) => s.query)).toEqual(["body shop Smyrna GA"]);
    await expectCode(getMapsAutopilot({ actorUserId: "other", orgId: orgA }), "NOT_FOUND");
  });
});

describe("an autopilot pass", () => {
  it("does nothing while off, paused or without the operator key, and never calls Firecrawl then", async () => {
    const calls: unknown[] = []; const deps = { ...approved, env: { WOS_FIRECRAWL_API_KEY: KEY }, fetch: fake(() => ok([row(1)]), calls), authority: clear(orgA) };
    expect((await runMapsAutopilotPass({ orgId: orgA, actorUserId: null, deps })).status).toBe("off");
    await turnOn();
    expect((await runMapsAutopilotPass({ orgId: orgA, actorUserId: null, deps: { ...deps, env: {} } })).status).toBe("not_configured");
    await setAgentsPaused({ actorUserId: "owner", orgId: orgA, paused: true });
    expect((await runMapsAutopilotPass({ orgId: orgA, actorUserId: null, deps })).status).toBe("paused");
    await setFeatureFlag({ actorUserId: "owner", orgId: orgA, flag: "lead_src_maps", enabled: false });
    expect((await runMapsAutopilotPass({ orgId: orgA, actorUserId: null, deps })).status).toBe("flag_off");
    expect(calls).toHaveLength(0);
  });

  it("saves only new businesses, skips known customers and suppressed ones, reads websites, and waits a week before searching again", async () => {
    await turnOn();
    const calls: unknown[] = []; const fetched: string[] = []; let now = T0;
    const rows = [row(1), row(2), row(3), row(4, { business_status: "temporarily_closed" })];
    const deps = { ...approved, env: { WOS_FIRECRAWL_API_KEY: KEY }, fetch: fake(() => ok(rows), calls), authority: clear(orgA, [orgKeyOf("Test Body Shop 3")]), research: sites(fetched), now: () => new Date(now) };
    // A known customer with listing 2's name.
    await adminQuery("INSERT INTO contacts (tenant_id, name, company, source) VALUES ($1, 'Test Body Shop 2', 'Test Body Shop 2', 'manual')", [orgA]);

    const p1 = await runMapsAutopilotPass({ orgId: orgA, actorUserId: null, deps });
    expect(p1).toMatchObject({ status: "ran", found: 4, saved: 1, skippedExisting: 1, blocked: 1, researched: 1, error: null });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ alexandria: { provider: "firecrawl-maps", options: { query: "auto body shop Smyrna GA" } } });
    expect(fetched.some((u) => u.startsWith("https://shop1.example/"))).toBe(true);
    const contacts = await listContacts({ actorUserId: "owner", orgId: orgA });
    expect(contacts.map((c) => c.name).sort()).toEqual(["Test Body Shop 1", "Test Body Shop 2"]);
    expect(await listPipeline({ actorUserId: "owner", orgId: orgA })).toHaveLength(1); // no extra deal for the known customer
    const notes = (await adminQuery("SELECT content FROM memory_records WHERE tenant_id = $1 AND scope_ref LIKE 'note:%'", [orgA])).map((r) => String(r.content));
    expect(notes.some((n) => /lead autopilot map search/.test(n))).toBe(true);
    const check = notes.find((n) => /Website check by the lead autopilot/.test(n)); expect(check, notes.join("\n")).toMatch(/commercial fleets/);
    const audit = await adminQuery("SELECT actor_type, action, metadata::text AS m FROM audit_events WHERE tenant_id = $1 AND action LIKE 'demand.maps.%' AND action <> 'demand.maps.autopilot.save' ORDER BY seq", [orgA]);
    expect(audit.every((a) => a.actor_type === "system")).toBe(true); expect(audit.map((a) => String(a.m)).join()).not.toContain(KEY);

    now = T0 + DAY;
    expect((await runMapsAutopilotPass({ orgId: orgA, actorUserId: null, deps })).status).toBe("nothing_due");
    expect(calls).toHaveLength(1);

    now = T0 + 7 * DAY;
    const p3 = await runMapsAutopilotPass({ orgId: orgA, actorUserId: null, deps });
    expect(p3).toMatchObject({ status: "ran", saved: 0 }); expect(calls).toHaveLength(2);
    expect(await listContacts({ actorUserId: "owner", orgId: orgA })).toHaveLength(2); // nothing duplicated
  });

  it("stops before a paid call when the month's credits are used, and the person's daily limit ignores autopilot searches", async () => {
    await turnOn(["auto body shop Smyrna GA", "car dealership Smyrna GA"]);
    const calls: unknown[] = [];
    const deps = { ...approved, env: { WOS_FIRECRAWL_API_KEY: KEY, WOS_FIRECRAWL_MONTHLY_CREDITS: "15", WOS_FIRECRAWL_MAPS_DAILY_SEARCHES: "1" }, fetch: fake(() => ok([row(1)]), calls), authority: clear(orgA), research: sites([]), now: () => new Date(T0) };
    expect((await runMapsAutopilotPass({ orgId: orgA, actorUserId: null, deps })).status).toBe("ran");
    expect((await runMapsAutopilotPass({ orgId: orgA, actorUserId: null, deps })).status).toBe("budget_used");
    expect(calls).toHaveLength(1);
    await expectCode(mapsSearch({ actorUserId: "owner", orgId: orgA, query: "tow truck Smyrna GA", deps }), "QUOTA_EXCEEDED");
    const roomy = { ...deps, env: { ...deps.env, WOS_FIRECRAWL_MONTHLY_CREDITS: "450" } };
    await mapsSearch({ actorUserId: "owner", orgId: orgA, query: "tow truck Smyrna GA", deps: roomy }); // first person search today still allowed
    await expectCode(mapsSearch({ actorUserId: "owner", orgId: orgA, query: "tow truck Smyrna GA", deps: roomy }), "RATE_LIMITED");
  });

  it("a manager can run it now; a member cannot", async () => {
    await turnOn();
    const deps = { ...approved, env: { WOS_FIRECRAWL_API_KEY: KEY }, fetch: fake(() => ok([row(1)])), authority: clear(orgA), research: sites([]), now: () => new Date(T0) };
    await expectCode(runMapsAutopilotPass({ orgId: orgA, actorUserId: "member", deps }), "FORBIDDEN");
    expect((await runMapsAutopilotPass({ orgId: orgA, actorUserId: "owner", deps })).saved).toBe(1);
  });

  it("the worker runner visits only workspaces with map search on", async () => {
    await turnOn();
    const calls: unknown[] = [];
    process.env.WOS_FIRECRAWL_API_KEY = KEY;
    try {
      const r = await runMapsAutopilotAllTenants({ deps: { ...approved, env: { WOS_FIRECRAWL_API_KEY: KEY }, fetch: fake(() => ok([row(1)]), calls), authority: clear(orgA), research: sites([]), now: () => new Date(T0) } });
      expect(r).toMatchObject({ tenantsScanned: 1, tenantsRun: 1, saved: 1, errors: 0 });
      expect(await listContacts({ actorUserId: "other", orgId: orgB })).toHaveLength(0);
    } finally { delete process.env.WOS_FIRECRAWL_API_KEY; }
  });
});
