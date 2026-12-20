import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { withTenant } from "@wos/db";
import {
  AppError,
  configureEngine,
  createOrg,
  hydrateCustomPack,
  inviteMember,
  leadPack,
  listCustomPacks,
  MockLedger,
  MockModelProvider,
  mockTools,
  ModelRouter,
  resolvePack,
  saveCustomPack,
  scoreEngineMatch,
  scoutTools,
  setFeatureFlag,
  stopBoss,
  ToolRegistry,
  validateCustomDef,
  validateLeadPack,
  type CustomPackDef,
} from "../src/index";
import { resetDb, seedUser } from "../../db/test/helpers";

const OWNER = "cp-owner";
const MEMBER = "cp-member";
let orgId: string;

function def(overrides: Partial<CustomPackDef> = {}): CustomPackDef {
  return {
    id: randomUUID(),
    label: "Fence installation",
    summary: "Storm and permit signals for fence shops.",
    signalKinds: ["hail", "wind", "permit"],
    seasonMultipliers: Array.from({ length: 12 }, () => 1),
    questions: ["What is the property address?", "How soon are you looking to start?", "Are you the decision maker?"],
    stages: ["New lead", "Contacted", "Quoted", "Won"],
    smsTemplate: "Hi {name}, this is {business}. Storms were reported near {place} — we can check your fence.",
    whyRelevant: "Wind and hail reports are honest triggers for fence inspection outreach.",
    limitations: "Signals are regional indicators; they say nothing about any specific fence.",
    createdBy: OWNER,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

beforeEach(async () => {
  await resetDb();
  for (const u of [OWNER, MEMBER]) await seedUser(u, `${u}@example.test`);
  configureEngine({
    router: new ModelRouter([new MockModelProvider(() => ({}))], "mock"),
    tools: new ToolRegistry().register(...mockTools(new MockLedger()), ...scoutTools()),
    retryBaseSeconds: 1,
  });
  orgId = (await createOrg({ actorUserId: OWNER, name: "Custom Co" })).orgId;
  await inviteMember({ actorUserId: OWNER, orgId, email: `${MEMBER}@example.test`, role: "member" });
});

afterAll(async () => {
  await stopBoss();
});

describe("custom packs", () => {
  it("saves, hydrates and resolves a pack that passes the same validation as shipped packs", async () => {
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
    const saved = await saveCustomPack({ actorUserId: OWNER, orgId, def: def() });
    const pack = await withTenant(orgId, (tx) => resolvePack(tx, `custom:${saved.id}`));
    expect(pack).not.toBeNull();
    expect(pack!.id).toBe(`custom:${saved.id}`);
    expect(validateLeadPack(pack!)).toEqual([]);
    expect(pack!.compliance.quietHours).toEqual({ start: 21, end: 8 });
  });

  it("reports the first structural problem plainly", async () => {
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
    await expect(saveCustomPack({ actorUserId: OWNER, orgId, def: def({ label: "ab" }) })).rejects.toSatisfy(
      (e: unknown) => e instanceof AppError && e.code === "VALIDATION" && /label/i.test(e.message),
    );
    expect(validateCustomDef(def({ questions: ["only one"] }))).toEqual(["questions must have 3–6 entries"]);
  });

  it("drops unknown signal kinds silently and keeps the known ones", async () => {
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
    const saved = await saveCustomPack({ actorUserId: OWNER, orgId, def: def({ signalKinds: ["hail", "warp_drive"] }) });
    const pack = await withTenant(orgId, (tx) => resolvePack(tx, `custom:${saved.id}`));
    expect(pack!.signalKinds).toEqual(["hail"]);
    // A pack whose kinds are ALL unknown is refused, not silently emptied.
    await expect(saveCustomPack({ actorUserId: OWNER, orgId, def: def({ signalKinds: ["warp_drive"] }) })).rejects.toSatisfy(
      (e: unknown) => e instanceof AppError && e.code === "VALIDATION",
    );
  });

  it("is manager-only and flag-gated", async () => {
    await expect(saveCustomPack({ actorUserId: OWNER, orgId, def: def() })).rejects.toThrow(/turn on lead engine/i);
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
    await expect(saveCustomPack({ actorUserId: MEMBER, orgId, def: def() })).rejects.toThrow(/permission/i);
  });

  it("lists custom packs with a (custom) suffix for staff", async () => {
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
    await saveCustomPack({ actorUserId: OWNER, orgId, def: def() });
    const rows = await listCustomPacks({ actorUserId: MEMBER, orgId });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.label).toBe("Fence installation (custom)");
  });

  it("resolvePack returns null for unknown, malformed and shipped-looking ids", async () => {
    await withTenant(orgId, async (tx) => {
      expect(await resolvePack(tx, `custom:${randomUUID()}`)).toBeNull();
      expect(await resolvePack(tx, "custom:not-a-uuid")).toBeNull();
      expect(await resolvePack(tx, "roofing")).toEqual(leadPack("roofing"));
      expect(await resolvePack(tx, "plumbing")).toEqual(leadPack("plumbing"));
      expect(await resolvePack(tx, "underwater_basket_weaving")).toBeNull();
    });
  });

  it("scores custom-pack signals at the generic mid-band relevance (18/30)", () => {
    const pack = hydrateCustomPack(def());
    const r = scoreEngineMatch(pack, {
      signal: { kind: "hail", magnitude: 2, magnitudeUnit: "in", eventAt: new Date("2026-11-02T00:00:00Z") },
      distanceMiles: 2,
      reliability: "import_with_coordinates",
      engaged: false,
      now: new Date("2026-11-04T00:00:00Z"),
    });
    expect(r.breakdown.signalRelevance).toMatchObject({ points: 18, max: 30 });
    expect(r.score).toBe(18 + 20 + 20 + 10 + 0);
  });
});
