import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  configureEngine, createOrg, getOpportunity, importProspects, listOpportunities, MockLedger, MockModelProvider, mockTools, ModelRouter,
  reviewBusinessProfile, runEngineScan, saveEngineConfig, saveBusinessProfile, scoutTools, setFeatureFlag, stopBoss, ToolRegistry, uploadStormReports,
  addSuppression, evaluateMatch, leadPack,
  type StoredIntelligence,
} from "../src/index";
import { resetDb, seedUser } from "../../db/test/helpers";

const OWNER = "li-owner";
const OTHER = "li-other";
let orgId = "";
const NOW = new Date("2026-11-04T00:00:00Z");

const SPC = `Time,Size,Location,County,State,Lat,Lon,Comments
2105,175,2 W Richardson,Dallas,TX,32.95,-96.76,Golf ball size hail. (FWD)
`;
const PROSPECTS = `name,email,address,city,county,state,zip,lat,lon
Ana Diaz,ana@example.test,1 Elm St,Richardson,Dallas,TX,75080,32.96,-96.74
Ben Ode,ben@example.test,2 Oak St,Mesquite,Dallas,TX,75149,,,
`;
const profile = () => ({
  vertical: "roofing", services: ["Service"], idealCustomer: "Local customers",
  serviceArea: { states: [], counties: [{ state: "TX", county: "Dallas County" }], center: null },
  settings: { radiusMiles: 10, lookbackDays: 30, minScore: 30 },
});
const intel = (o: { explanation: unknown }) => (o.explanation as { intelligence?: StoredIntelligence }).intelligence;

async function setup(org: string, user: string, vertical = "roofing") {
  await setFeatureFlag({ actorUserId: user, orgId: org, flag: "lead_engine", enabled: true });
  await saveBusinessProfile({ actorUserId: user, orgId: org, profile: profile() });
  await saveEngineConfig({ actorUserId: user, orgId: org, packId: vertical, enabledSources: ["storms"], seasonality: true });
  await reviewBusinessProfile({ actorUserId: user, orgId: org });
  await uploadStormReports({ actorUserId: user, orgId: org, csv: SPC, reportDay: "2026-11-01" });
  await importProspects({ actorUserId: user, orgId: org, csv: PROSPECTS, label: "Past customers", usageRights: "Our own customer list from past jobs.", attest: true });
}

beforeEach(async () => {
  await resetDb();
  for (const u of [OWNER, OTHER]) await seedUser(u, `${u}@example.test`);
  configureEngine({ router: new ModelRouter([new MockModelProvider(() => ({}))], "mock"), tools: new ToolRegistry().register(...mockTools(new MockLedger()), ...scoutTools()), retryBaseSeconds: 1 });
  orgId = (await createOrg({ actorUserId: OWNER, name: "Intel Co" })).orgId;
});
afterAll(async () => { await stopBoss(); });

describe("scan -> intelligence -> Lead Finder data", () => {
  it("every created lead carries separate scores, classification, rating, coverage and a traceable breakdown", async () => {
    await setup(orgId, OWNER);
    const r = await runEngineScan({ actorUserId: OWNER, orgId }, NOW);
    expect(r.created).toBeGreaterThanOrEqual(1);
    const opps = await listOpportunities({ actorUserId: OWNER, orgId });
    for (const o of opps) {
      const i = intel(o)!;
      expect(i, o.prospect.name).toBeDefined();
      expect(i.version).toBe(1);
      expect(i.icpFit).not.toBeNull();
      expect(typeof i.intent).toBe("number");
      expect(typeof i.contactability).toBe("number");
      expect(i.priority).toBeGreaterThanOrEqual(1);
      expect(i.dataCoverage).toBeGreaterThan(0);
      expect(["hot", "warm", "nurture", "new", "unqualified"]).toContain(i.classification);
      for (const c of i.contributions) {
        expect(c.signalId).toBeTruthy();
        expect(c.source).toMatch(/NOAA/);
        expect(new Date(c.at).toString()).not.toBe("Invalid Date");
      }
    }
  });

  it("public storm evidence alone is capped: never hot, and fit coverage is honest about unknown industry", async () => {
    await setup(orgId, OWNER);
    await runEngineScan({ actorUserId: OWNER, orgId }, NOW);
    const ana = (await listOpportunities({ actorUserId: OWNER, orgId })).find((o) => o.prospect.name === "Ana Diaz")!;
    const i = intel(ana)!;
    expect(i.classification).toBe("nurture"); // public evidence + thin fit data is never warm or hot
    expect(i.priority).toBeLessThanOrEqual(4);
    expect(i.intent).toBeLessThanOrEqual(45);
    expect(i.dataCoverage).toBeLessThan(60);
    expect(i.warnings.join(" ")).toMatch(/No verified contact channel/);
    expect(i.reasons.join(" ")).toMatch(/hail/i);
  });

  it("reprocessing the same scan is idempotent: same scores, no duplicate leads or signals", async () => {
    await setup(orgId, OWNER);
    await runEngineScan({ actorUserId: OWNER, orgId }, NOW);
    const a = await listOpportunities({ actorUserId: OWNER, orgId });
    const second = await runEngineScan({ actorUserId: OWNER, orgId }, NOW);
    const b = await listOpportunities({ actorUserId: OWNER, orgId });
    expect(second.created).toBe(0);
    expect(b).toHaveLength(a.length);
    for (const o of b) {
      const before = intel(a.find((x) => x.id === o.id)!)!;
      const after = intel(o)!;
      expect(after.intent).toBe(before.intent);
      expect(after.opportunity).toBe(before.opportunity);
      expect(after.contributions.map((c) => c.signalId)).toEqual(before.contributions.map((c) => c.signalId));
      expect(new Set(after.contributions.map((c) => c.signalId)).size).toBe(after.contributions.length);
    }
  });

  it("stale evidence loses influence: a later scan after the window keeps history but drops intent to zero", async () => {
    await setup(orgId, OWNER);
    await runEngineScan({ actorUserId: OWNER, orgId }, NOW);
    const before = intel((await listOpportunities({ actorUserId: OWNER, orgId })).find((o) => o.prospect.name === "Ana Diaz")!)!;
    expect(before.intent).toBeGreaterThan(0);
    await runEngineScan({ actorUserId: OWNER, orgId }, new Date("2027-02-01T00:00:00Z"));
    const ana = (await listOpportunities({ actorUserId: OWNER, orgId })).find((o) => o.prospect.name === "Ana Diaz")!;
    const after = intel(ana)!;
    expect(after.intent).toBe(0);
    expect(after.signalWindow).toBe("none_in_window");
    expect(after.classification).not.toBe("hot");
    expect((ana.explanation as { evidence: unknown[] }).evidence.length).toBeGreaterThan(0); // history preserved
  });

  it("a suppressed email is flagged do-not-contact without changing the stored lead history", async () => {
    await setup(orgId, OWNER);
    await addSuppression({ actorUserId: OWNER, orgId, email: "ana@example.test", reason: "opt_out" });
    await runEngineScan({ actorUserId: OWNER, orgId }, NOW);
    const ana = (await listOpportunities({ actorUserId: OWNER, orgId })).find((o) => o.prospect.name === "Ana Diaz")!;
    const i = intel(ana)!;
    expect(i.suppression.blocked).toBe(true);
    expect(i.contactability).toBe(0);
    expect(i.nextAction).toMatch(/Do not contact/);
  });

  it("tenant isolation: each org sees only its own leads and prospects; ids never overlap", async () => {
    await setup(orgId, OWNER);
    await runEngineScan({ actorUserId: OWNER, orgId }, NOW);
    const other = (await createOrg({ actorUserId: OTHER, name: "Other Co" })).orgId;
    expect(await listOpportunities({ actorUserId: OTHER, orgId: other })).toHaveLength(0);
    await setup(other, OTHER, "roofing");
    await runEngineScan({ actorUserId: OTHER, orgId: other }, NOW);
    const mine = await listOpportunities({ actorUserId: OWNER, orgId });
    const theirs = await listOpportunities({ actorUserId: OTHER, orgId: other });
    expect(mine.length).toBeGreaterThan(0);
    expect(theirs.length).toBeGreaterThan(0);
    expect(mine.every((o) => o.tenantId === orgId)).toBe(true);
    expect(theirs.every((o) => o.tenantId === other)).toBe(true);
    expect(mine.filter((o) => theirs.some((t) => t.id === o.id))).toHaveLength(0);
    // a suppression in one org never touches the other
    await addSuppression({ actorUserId: OWNER, orgId, email: "ana@example.test", reason: "opt_out" });
    const theirsAfter = (await listOpportunities({ actorUserId: OTHER, orgId: other })).find((o) => o.prospect.name === "Ana Diaz")!;
    expect(intel(theirsAfter)!.suppression.blocked).toBe(false);
  });

  it("a suppression added AFTER the scan shows immediately, without waiting for the next scan", async () => {
    await setup(orgId, OWNER);
    await runEngineScan({ actorUserId: OWNER, orgId }, NOW);
    const before = intel((await listOpportunities({ actorUserId: OWNER, orgId })).find((o) => o.prospect.name === "Ana Diaz")!)!;
    expect(before.suppression.blocked).toBe(false);
    await addSuppression({ actorUserId: OWNER, orgId, email: "ana@example.test", reason: "opt_out" });
    const ana = (await listOpportunities({ actorUserId: OWNER, orgId })).find((o) => o.prospect.name === "Ana Diaz")!;
    const after = intel(ana)!;
    expect(after.suppression.blocked).toBe(true);
    expect(after.contactability).toBe(0);
    expect(after.nextAction).toMatch(/Do not contact/);
    expect(after.classification).toBe(before.classification); // independent of classification
    expect(after.contributions).toEqual(before.contributions); // history untouched
    const detail = await getOpportunity({ actorUserId: OWNER, orgId, opportunityId: ana.id });
    expect(intel({ explanation: detail.opportunity.explanation })!.suppression.blocked).toBe(true);
  });

  it("an aged-out lead keeps its fit facts, stays nurture (not 'new'), and a no-change rescan writes nothing", async () => {
    await setup(orgId, OWNER);
    await runEngineScan({ actorUserId: OWNER, orgId }, NOW);
    const later = new Date("2027-02-01T00:00:00Z");
    await runEngineScan({ actorUserId: OWNER, orgId }, later);
    const a = (await listOpportunities({ actorUserId: OWNER, orgId })).find((o) => o.prospect.name === "Ana Diaz")!;
    const i = intel(a)!;
    expect(i.classification).toBe("nurture");
    expect(i.icpFit).not.toBeNull();
    const second = await runEngineScan({ actorUserId: OWNER, orgId }, new Date(later.getTime() + 60_000));
    expect(second.updated).toBe(0);
    const b = (await listOpportunities({ actorUserId: OWNER, orgId })).find((o) => o.prospect.name === "Ana Diaz")!;
    expect(intel(b)!.evaluatedAt).toBe(i.evaluatedAt);
  });

  it("six industry packs score the same facts through their own relevance (pure, no migration needed)", () => {
    const facts = { address: "1 Main", email: null, createdAt: new Date("2026-06-01T00:00:00Z"), engaged: false, consentedEmail: false, suppressed: false };
    const mk = (kind: string, magnitude: number | null, unit: "in" | "mph" | null) => [{ id: `${kind}-1`, kind, eventAt: new Date("2026-11-02T00:00:00Z"), demo: false, source: "test feed", magnitude, magnitudeUnit: unit, description: kind, distanceMiles: 2 }];
    const fit = (packId: string, kind: string, m: number | null, u: "in" | "mph" | null) => evaluateMatch(leadPack(packId)!, facts, mk(kind, m, u), 10, NOW).icpFit!;
    const out = {
      roofing: fit("roofing", "hail", 1.75, "in"),
      auto_glass: fit("auto_glass", "hail", 1.75, "in"),
      hvac: fit("hvac", "permit", null, null),
      pest_control: fit("pest_control", "pest_pressure", null, null),
      solar: fit("solar", "solar_fit", null, null),
      telecom: fit("telecom", "broadband_gap", null, null),
    };
    expect(Object.values(out).every((v) => v > 0)).toBe(true);
    expect(new Set(Object.values(out)).size).toBeGreaterThan(1);
    // a hail signal means something very different to HVAC than to roofing
    expect(fit("hvac", "hail", 1.75, "in")).not.toBe(out.roofing);
  });
});
