import { sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { withTenant } from "@wos/db";
import {
  configureEngine,
  createOrg,
  FEEDBACK_MIN_OUTCOMES,
  feedbackStatus,
  getKindMultipliers,
  importProspects,
  leadPack,
  MockLedger,
  MockModelProvider,
  mockTools,
  ModelRouter,
  recomputeKindMultipliers,
  reviewBusinessProfile,
  runEngineScan,
  saveBusinessProfile,
  scoreEngineMatch,
  scoutTools,
  setFeatureFlag,
  stopBoss,
  ToolRegistry,
  uploadStormReports,
} from "../src/index";
import { resetDb, seedUser } from "../../db/test/helpers";
import { auditActions } from "./engine-helpers";

const OWNER = "fb-owner";
let orgId: string;
const NOW = new Date("2026-11-04T00:00:00Z");

const SPC = `Time,F_Scale,Location,County,State,Lat,Lon,Comments
2310,UNK,3 N Plano,Collin,TX,33.06,-96.70,Brief tornado reported by trained spotter. (FWD)
Time,Speed,Location,County,State,Lat,Lon,Comments
2200,65,Mesquite,Dallas,TX,32.77,-96.60,Measured gust. (FWD)
Time,Size,Location,County,State,Lat,Lon,Comments
2105,175,2 W Richardson,Dallas,TX,32.95,-96.76,Golf ball size hail. (FWD)
`;

// Nine future-"qualified" and nine future-"disqualified" prospects by the hail
// report, plus Wendy in Mesquite who matches the wind report only (the hail
// and tornado reports are more than 10 miles from her).
const PROSPECTS = [
  "name,email,address,city,county,state,zip,lat,lon",
  ...Array.from({ length: 9 }, (_, i) => `Qual ${i + 1},,${i + 1} Q St,Richardson,Dallas,TX,75080,32.95,-96.76`),
  ...Array.from({ length: 9 }, (_, i) => `Disq ${i + 1},,${i + 1} D St,Richardson,Dallas,TX,75080,32.95,-96.76`),
  "Wendy Vane,,9 Wind St,Mesquite,Dallas,TX,75149,32.77,-96.61",
].join("\n");

const PROFILE = {
  vertical: "roofing",
  services: ["Roof inspection"],
  serviceArea: { states: ["TX"], counties: [], center: null },
  settings: { radiusMiles: 10, lookbackDays: 30, minScore: 30 },
};

/** Scans once, then pins outcomes: 9 qualified on hail, 9 disqualified on wind. */
async function outcomesFixture() {
  await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
  await saveBusinessProfile({ actorUserId: OWNER, orgId, profile: PROFILE });
  await reviewBusinessProfile({ actorUserId: OWNER, orgId });
  await uploadStormReports({ actorUserId: OWNER, orgId, csv: SPC, reportDay: "2026-11-01" });
  await importProspects({ actorUserId: OWNER, orgId, csv: PROSPECTS, label: "Past customers", usageRights: "Our own customer list from past jobs.", attest: true });
  const scan = await runEngineScan({ actorUserId: OWNER, orgId }, NOW);
  expect(scan.created).toBe(19);
  await withTenant(orgId, async (tx) => {
    const kinds = Object.fromEntries(
      ((await tx.execute(sql`SELECT id, kind FROM signal_observations`)).rows as { id: string; kind: string }[]).map((r) => [r.kind, r.id]),
    );
    await tx.execute(sql`UPDATE opportunities o SET stage = 'qualified', qualification = '{"test":true}'::jsonb, signal_ids = ARRAY[${kinds.hail}]::uuid[]
      FROM prospects p WHERE p.id = o.prospect_id AND p.name LIKE 'Qual %'`);
    await tx.execute(sql`UPDATE opportunities o SET stage = 'disqualified', disqualified_reason = 'test outcome', signal_ids = ARRAY[${kinds.wind}]::uuid[]
      FROM prospects p WHERE p.id = o.prospect_id AND p.name LIKE 'Disq %'`);
    await tx.execute(sql`UPDATE opportunities o SET signal_ids = ARRAY[${kinds.wind}]::uuid[]
      FROM prospects p WHERE p.id = o.prospect_id AND p.name = 'Wendy Vane'`);
  });
}

beforeEach(async () => {
  await resetDb();
  await seedUser(OWNER, `${OWNER}@example.test`);
  configureEngine({
    router: new ModelRouter([new MockModelProvider(() => ({}))], "mock"),
    tools: new ToolRegistry().register(...mockTools(new MockLedger()), ...scoutTools()),
    retryBaseSeconds: 1,
  });
  orgId = (await createOrg({ actorUserId: OWNER, name: "Feedback Co" })).orgId;
});

afterAll(async () => {
  await stopBoss();
});

describe("outcome feedback (flag lead_feedback)", () => {
  it("learns per-kind multipliers from won and lost outcomes, clamped and explainable", async () => {
    await outcomesFixture();
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_feedback", enabled: true });
    const r = await withTenant(orgId, (tx) => recomputeKindMultipliers(tx, orgId, "test", NOW));
    expect(r).toEqual({ kindsEvaluated: 2, kindsAdjusted: 2 });
    const kinds = await withTenant(orgId, (tx) => getKindMultipliers(tx));
    // Baseline (smoothed) = (9+1)/(18+2) = 0.5. Hail: (9+1)/11 / 0.5 → clamped to 1.5.
    expect(kinds.hail).toEqual({ m: 1.5, n: 9, advanced: 9, disqualified: 0 });
    // Wind: (0+1)/11 / 0.5 → clamped to 0.5.
    expect(kinds.wind).toEqual({ m: 0.5, n: 9, advanced: 0, disqualified: 9 });
    expect(kinds.tornado).toBeUndefined(); // no outcomes at all
    expect((await auditActions(orgId)).some((a) => a.action === "lead_engine.feedback.recompute" && a.outcome === "success")).toBe(true);
  });

  it("kinds below the minimum sample keep their weight at 1 (no record)", async () => {
    await outcomesFixture();
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_feedback", enabled: true });
    // Leave only 5 outcomes per kind: below FEEDBACK_MIN_OUTCOMES.
    await withTenant(orgId, async (tx) => {
      await tx.execute(sql`UPDATE opportunities o SET stage = 'prospect', qualification = NULL, disqualified_reason = NULL FROM prospects p
        WHERE p.id = o.prospect_id AND p.name IN ('Qual 6', 'Qual 7', 'Qual 8', 'Qual 9', 'Disq 6', 'Disq 7', 'Disq 8', 'Disq 9')`);
    });
    const r = await withTenant(orgId, (tx) => recomputeKindMultipliers(tx, orgId, "test", NOW));
    expect(r.kindsAdjusted).toBe(0);
    expect(await withTenant(orgId, (tx) => getKindMultipliers(tx))).toEqual({});
    expect(FEEDBACK_MIN_OUTCOMES).toBe(8);
  });

  it("is a no-op with the flag off: nothing learned, nothing audited, scores unchanged", async () => {
    await outcomesFixture();
    const r = await withTenant(orgId, (tx) => recomputeKindMultipliers(tx, orgId, "test", NOW));
    expect(r).toEqual({ kindsEvaluated: 0, kindsAdjusted: 0 });
    expect(await withTenant(orgId, (tx) => getKindMultipliers(tx))).toEqual({});
    expect((await auditActions(orgId)).some((a) => a.action === "lead_engine.feedback.recompute")).toBe(false);
    const status = await withTenant(orgId, (tx) => feedbackStatus(tx));
    expect(status).toEqual({ enabled: false, updatedAt: null, kinds: {} });
  });

  it("a rescan scores with the learned weights and the explanation says so", async () => {
    await outcomesFixture();
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_feedback", enabled: true });
    await runEngineScan({ actorUserId: OWNER, orgId }, NOW);
    const [row] = await withTenant(orgId, async (tx) =>
      (await tx.execute(sql`SELECT o.score, o.score_breakdown FROM opportunities o JOIN prospects p ON p.id = o.prospect_id WHERE p.name = 'Wendy Vane'`)).rows as {
        score: number;
        score_breakdown: { signalRelevance: { points: number; why: string } };
      }[],
    );
    // Wind 65 mph is 12 relevance points in the roofing pack; ×0.5 → 6.
    expect(row!.score_breakdown.signalRelevance.points).toBe(6);
    expect(row!.score_breakdown.signalRelevance.why).toMatch(/adjusted ×0\.50 from your past results \(9 outcomes\)/);
  });

  it("unit: multipliers scale points, cap at the factor max, and stay silent at ×1", () => {
    const pack = leadPack("roofing")!;
    const base = {
      signal: { kind: "wind", magnitude: 65, magnitudeUnit: "mph" as const, eventAt: new Date("2026-11-02T00:00:00Z") },
      distanceMiles: 2,
      reliability: "import_with_coordinates" as const,
      engaged: false,
      now: NOW,
    };
    expect(scoreEngineMatch(pack, base).breakdown.signalRelevance.points).toBe(12);
    const down = scoreEngineMatch(pack, base, { kindMultipliers: { wind: { m: 0.5, n: 9, advanced: 0, disqualified: 9 } } });
    expect(down.breakdown.signalRelevance.points).toBe(6);
    expect(down.breakdown.signalRelevance.why).toMatch(/adjusted ×0\.50/);
    const up = scoreEngineMatch(
      pack,
      { ...base, signal: { kind: "hail", magnitude: 1.75, magnitudeUnit: "in", eventAt: base.signal.eventAt } },
      { kindMultipliers: { hail: { m: 1.5, n: 9, advanced: 9, disqualified: 0 } } },
    );
    expect(up.breakdown.signalRelevance.points).toBe(30); // capped at the factor max
    const flat = scoreEngineMatch(pack, base, { kindMultipliers: { wind: { m: 1, n: 20, advanced: 10, disqualified: 10 } } });
    expect(flat.breakdown.signalRelevance.why).not.toMatch(/adjusted/);
  });

  it("feedbackStatus reports what was learned, for reports and UI", async () => {
    await outcomesFixture();
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_feedback", enabled: true });
    await withTenant(orgId, (tx) => recomputeKindMultipliers(tx, orgId, "test", NOW));
    const status = await withTenant(orgId, (tx) => feedbackStatus(tx));
    expect(status.enabled).toBe(true);
    expect(status.updatedAt).toBe(NOW.toISOString());
    expect(Object.keys(status.kinds).sort()).toEqual(["hail", "wind"]);
  });
});
