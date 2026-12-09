import { describe, expect, it } from "vitest";
import { IcpProfileSchema, icpDimensions, draftIcpFromDescription, usableForScoring, distanceMiles } from "../src/intelligence/icp";
import { profileFromSettings, snapshotToRequest, requestFromJson, requestToJson, currentRecommendation } from "../src/intelligence/worker";
import { evaluateOpportunity } from "../src/intelligence/evaluate";

const profile = (o: object = {}) => IcpProfileSchema.parse({ version: "v1", origin: "manual", status: "reviewed", reviewedBy: "owner", industries: ["warehouse"], geography: { states: ["TX"] }, ...o });
const T = "11111111-1111-4111-8111-111111111111", P = "22222222-2222-4222-8222-222222222222";

describe("ICP schema and dimensions", () => {
  it("rejects unknown keys, bad tokens, and reviewed-without-reviewer", () => {
    expect(IcpProfileSchema.safeParse({ version: "v", origin: "manual", status: "draft", reviewedBy: null, bogus: 1 }).success).toBe(false);
    expect(IcpProfileSchema.safeParse({ version: "v", origin: "manual", status: "draft", industries: ["Bad Token"] }).success).toBe(false);
    expect(IcpProfileSchema.safeParse({ version: "v", origin: "manual", status: "reviewed", reviewedBy: null }).success).toBe(false);
  });
  it("unknown attributes are null, never a match or a miss", () => {
    const d = icpDimensions(profile(), { state: "TX", county: null, lat: null, lon: null, attributes: {} });
    expect(d.dims.industry).toBeNull();
    expect(d.dims.geography).toBe(0.6);
    expect(icpDimensions(profile(), { state: "TX", county: null, lat: null, lon: null, attributes: { industry: "warehouse" } }).dims.industry).toBe(1);
    expect(icpDimensions(profile(), { state: "TX", county: null, lat: null, lon: null, attributes: { industry: "retail" } }).dims.industry).toBe(0);
  });
  it("exclusions are reported", () => {
    const d = icpDimensions(profile({ exclusions: { industries: ["retail"] } }), { state: "TX", county: null, lat: null, lon: null, attributes: { industry: "retail" } });
    expect(d.excludedBy).toEqual(["excluded_industry:retail"]);
  });
  it("distance is sane", () => { expect(Math.round(distanceMiles({ lat: 32.78, lon: -96.8 }, { lat: 29.76, lon: -95.37 }))).toBeGreaterThan(200); });
});

describe("AI-assisted drafting never simulates or self-approves", () => {
  it("is unavailable without a model", async () => { expect(await draftIcpFromDescription("small warehouses in Texas", undefined)).toEqual({ available: false, reason: "ai_not_configured" }); });
  it("forces draft/ai_assisted regardless of what the model claims, and a draft is not usable for scoring", async () => {
    const r = await draftIcpFromDescription("small warehouses in Texas please", async () => ({ industries: ["warehouse"], status: "reviewed", reviewedBy: "me", origin: "manual" }));
    expect(r).toMatchObject({ available: true, ok: true });
    if (r.available && r.ok) { expect(r.profile.status).toBe("draft"); expect(r.profile.origin).toBe("ai_assisted"); expect(usableForScoring(r.profile)).toBe(false); }
  });
  it("invalid model output is an error, not a profile", async () => {
    expect(await draftIcpFromDescription("small warehouses in Texas please", async () => ({ industries: ["Bad Token!"] }))).toMatchObject({ ok: false });
    expect(await draftIcpFromDescription("small warehouses in Texas please", async () => { throw new Error("boom"); })).toMatchObject({ ok: false });
  });
});

describe("snapshot → request", () => {
  const snap = (o: Record<string, unknown> = {}) => ({
    identity: "verified", latestSeq: 0, prospect: { id: P, state: "TX", county: null, lat: null, lon: null, createdAt: "2030-01-01T00:00:00Z", hasAddress: true, demo: false },
    profile: { settings: { icp: profile() }, serviceArea: { states: ["TX"] } }, attributes: [{ attribute: "industry", value: "warehouse" }], events: [],
    verification: { email: "unverified", sms: "unverified", voice: "unverified" }, suppression: { email: "none", sms: "none", voice: "none" }, consent: { email: "none", sms: "none", voice: "none" }, terminal: [], ...o });
  it("builds and evaluates; a draft ICP in settings is ignored", () => {
    const asOf = new Date("2030-06-15T16:00:00Z");
    const r = snapshotToRequest(snap(), T, asOf);
    expect(r.icp.version).toBe("v1");
    expect(evaluateOpportunity(r).icpFit).not.toBeNull();
    expect(profileFromSettings({ icp: { ...profile(), status: "draft", reviewedBy: null } })).toBeNull();
    expect(snapshotToRequest(snap({ profile: { settings: { icp: { junk: 1 } }, serviceArea: null } }), T, asOf).icp.version).toBe("icp.none");
  });
  it("malformed snapshots are rejected, not coerced", () => {
    const asOf = new Date();
    expect(() => snapshotToRequest(snap({ identity: "bogus" }), T, asOf)).toThrow();
    expect(() => snapshotToRequest(snap({ events: "x" }), T, asOf)).toThrow();
    expect(() => snapshotToRequest(snap({ suppression: { email: "none" } }), T, asOf)).toThrow();
  });
  it("round-trips through JSON with identical fingerprints", () => {
    const r = snapshotToRequest(snap(), T, new Date("2030-06-15T16:00:00Z"));
    expect(evaluateOpportunity(requestFromJson(requestToJson(r))).fingerprint).toBe(evaluateOpportunity(r).fingerprint);
  });
  it("current recommendation honours a STOP that arrived after the stored evaluation", () => {
    const r = snapshotToRequest(snap(), T, new Date("2030-06-15T16:00:00Z"));
    const live = currentRecommendation(requestToJson(r), { suppression: { email: "none", sms: "suppressed", voice: "none" }, now: new Date("2030-06-16T16:00:00Z") });
    expect(live.nextAction.code).toBe("do_not_contact");
  });
});
