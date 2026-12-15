import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closePool, prospects, withTenant } from "@wos/db";
import {
  applyCsvMapping,
  chooseIndustry,
  clearDemoData,
  configureEngine,
  createOrg,
  finishOnboarding,
  getBusinessProfile,
  getOnboardingState,
  getPreset,
  latestBriefing,
  leadVerticalForIndustry,
  loadDemoData,
  lookupZip,
  markConnectLater,
  MockLedger,
  MockModelProvider,
  mockTools,
  scoutTools,
  ModelRouter,
  previewLeadCsv,
  proposeCsvMapping,
  qualificationQuestionsFor,
  saveBasics,
  saveBusinessProfile,
  finishLeadFinderSetup,
  quickstartBusiness,
  resetPlanCatalogCache,
  setFeatureFlag,
  skipDataStep,
  skipInvite,
  stopBoss,
  ToolRegistry,
} from "../src/index";
import { ownerQuery, resetDb, seedUser } from "../../db/test/helpers";

afterAll(async () => {
  await stopBoss();
  await closePool();
});

beforeEach(async () => {
  await resetDb();
  await seedUser("owner", "owner@example.test", "Olivia Owner");
  const ledger = new MockLedger();
  const model = new MockModelProvider(() => ({ text: "", toolCalls: [] }));
  configureEngine({ router: new ModelRouter([model], "mock"), tools: new ToolRegistry().register(...mockTools(ledger), ...scoutTools()), retryBaseSeconds: 1 });
});

/** The demo showcases the Lead Engine, so the flag goes on first — the same explicit click the wizard offers. */
async function enableDemoAndLoad(orgId: string) {
  await setFeatureFlag({ actorUserId: "owner", orgId, flag: "lead_engine", enabled: true });
  return loadDemoData({ actorUserId: "owner", orgId });
}

describe("presets", () => {
  it("roofing trial plan includes scout; general uses growth", () => {
    expect(getPreset("roofing").trialPlan).toBe("scout_pro");
    expect(getPreset("general").trialPlan).toBe("growth");
    expect(getPreset("roofing").morningBriefingHourLocal).toBe(7);
  });
});

describe("zip lookup", () => {
  it("resolves known metro ZIPs and never fabricates unknown ones", () => {
    expect(lookupZip("80202")).toMatchObject({ county: "Denver", state: "CO" });
    // Metro Atlanta (auto glass pilot): single-county ZIPs only.
    expect(lookupZip("30318")).toMatchObject({ county: "Fulton", state: "GA" });
    expect(lookupZip("30144")).toMatchObject({ county: "Cobb", state: "GA" });
    expect(lookupZip("30096")).toMatchObject({ county: "Gwinnett", state: "GA" });
    expect(lookupZip("30236")).toMatchObject({ county: "Clayton", state: "GA" });
    expect(lookupZip("00000")).toBeNull();
    expect(lookupZip("abc")).toBeNull();
  });
});

describe("csv mapping", () => {
  it("auto-maps common lead headers and flags missing name", () => {
    const csv = "Full Name,Email Address,Zip Code\nAda Lovelace,ada@example.test,80202\n";
    const p = proposeCsvMapping(csv);
    expect(p.mapping["Full Name"]).toBe("fullName");
    expect(p.mapping["Email Address"]).toBe("email");
    expect(p.mapping["Zip Code"]).toBe("postalCode");
    expect(p.missingRequired).toEqual([]);
    expect(p.previewRows).toHaveLength(1);
    const rows = applyCsvMapping(csv, p.mapping);
    expect(rows[0]).toMatchObject({ fullName: "Ada Lovelace", email: "ada@example.test", postalCode: "80202" });
  });
  it("reports missing required when no name column", () => {
    const p = previewLeadCsv("email,phone\na@b.c,1\n");
    expect(p.missingRequired).toContain("fullName");
  });
});

describe("wizard flow", () => {
  it("roofing: industry → basics → DEMO → finish produces a briefing", async () => {
    const { orgId } = await createOrg({ actorUserId: "owner", name: "Setup Co" });
    let state = await getOnboardingState({ actorUserId: "owner", orgId });
    expect(state.completedAt).toBeNull();
    expect(state.checklist.find((c) => c.id === "industry")?.done).toBe(false);

    state = await chooseIndustry({ actorUserId: "owner", orgId, industry: "roofing" });
    expect(state.industry).toBe("roofing");
    expect(state.plan).toBe("scout_pro");

    state = await saveBasics({
      actorUserId: "owner",
      orgId,
      name: "Summit Roofing",
      timezone: "America/Denver",
      zip: "80202",
    });
    expect(state.orgName).toBe("Summit Roofing");
    expect(state.timezone).toBe("America/Denver");

    const demo = await enableDemoAndLoad(orgId);
    expect(demo.prospects).toBeGreaterThan(0);
    expect(demo.leads).toBeGreaterThan(0);
    expect(demo.scanPending).toBe(false);
    state = await getOnboardingState({ actorUserId: "owner", orgId });
    expect(state.hasDemoData).toBe(true);

    state = await markConnectLater({ actorUserId: "owner", orgId, skipped: ["gmail", "hubspot", "stripe", "quickbooks"] });
    expect(state.step).toBe("invite");
    state = await skipInvite({ actorUserId: "owner", orgId });
    expect(state.step).toBe("finish");

    const fin = await finishOnboarding({ actorUserId: "owner", orgId });
    expect(fin.routineId).toBeTruthy();
    expect(fin.briefingRunId).toBeTruthy();

    const briefing = await latestBriefing({ actorUserId: "owner", orgId });
    expect(briefing).not.toBeNull();
    expect(briefing!.run.status).toBe("succeeded");

    state = await getOnboardingState({ actorUserId: "owner", orgId });
    expect(state.completedAt).not.toBeNull();
    expect(state.checklist.every((c) => c.done)).toBe(true);
  }, 60_000);

  it("clearDemoData removes only demo-flagged rows", async () => {
    const { orgId } = await createOrg({ actorUserId: "owner", name: "Demo Roof Co" });
    await chooseIndustry({ actorUserId: "owner", orgId, industry: "roofing" });
    await saveBasics({ actorUserId: "owner", orgId, name: "Demo Roof", timezone: "America/Chicago", zip: "75201" });
    await enableDemoAndLoad(orgId);
    const before = await withTenant(orgId, async (tx) => tx.select().from(prospects).where(eq(prospects.demo, true)));
    expect(before.length).toBeGreaterThan(0);
    const cleared = await clearDemoData({ actorUserId: "owner", orgId });
    expect(cleared.removed.prospects).toBe(before.length);
    const after = await withTenant(orgId, async (tx) => tx.select().from(prospects).where(eq(prospects.demo, true)));
    expect(after).toHaveLength(0);
  }, 60_000);

  it("general preset skips the DEMO step and still finishes a briefing", async () => {
    const { orgId } = await createOrg({ actorUserId: "owner", name: "Acme" });
    await chooseIndustry({ actorUserId: "owner", orgId, industry: "general" });
    await saveBasics({ actorUserId: "owner", orgId, name: "Acme Services", timezone: "America/New_York", zip: "10001" });
    await skipDataStep({ actorUserId: "owner", orgId });
    await markConnectLater({ actorUserId: "owner", orgId, skipped: ["gmail"] });
    await skipInvite({ actorUserId: "owner", orgId });
    const fin = await finishOnboarding({ actorUserId: "owner", orgId });
    expect(fin.briefingRunId).toBeTruthy();
    const state = await getOnboardingState({ actorUserId: "owner", orgId });
    expect(state.plan).toBe("growth");
    expect(state.completedAt).not.toBeNull();
    // Honest checklist: the skipped data step stays unchecked.
    expect(state.checklist.find((c) => c.id === "data")?.done).toBe(false);
  }, 60_000);

  it("unknown ZIP without county fails validation (no fabrication)", async () => {
    const { orgId } = await createOrg({ actorUserId: "owner", name: "X Co" });
    await chooseIndustry({ actorUserId: "owner", orgId, industry: "roofing" });
    await expect(
      saveBasics({ actorUserId: "owner", orgId, name: "X", timezone: "UTC", zip: "99999" }),
    ).rejects.toMatchObject({ code: "VALIDATION" });
  });
});

describe("every-trade onboarding (batch 7)", () => {
  it("maps onboarding industries onto lead packs", () => {
    expect(leadVerticalForIndustry("roofing")).toBe("roofing");
    expect(leadVerticalForIndustry("auto_glass")).toBe("auto_glass");
    expect(leadVerticalForIndustry("hvac")).toBe("hvac");
    expect(leadVerticalForIndustry("plumbing")).toBe("plumbing");
    expect(leadVerticalForIndustry("pest_control")).toBe("pest_control");
    expect(leadVerticalForIndustry("bakery")).toBe("generic");
    expect(leadVerticalForIndustry("general")).toBe("generic");
  });

  it("roofing basics still saves and reviews the Lead Finder profile", async () => {
    const { orgId } = await createOrg({ actorUserId: "owner", name: "Profile Co" });
    await chooseIndustry({ actorUserId: "owner", orgId, industry: "roofing" });
    await saveBasics({ actorUserId: "owner", orgId, name: "Profile Co", timezone: "America/Denver", zip: "80202" });
    const profile = await getBusinessProfile({ actorUserId: "owner", orgId });
    expect(profile).toMatchObject({ vertical: "roofing", status: "reviewed" });
  }, 60_000);

  it("every industry requires a service area so Lead Finder knows where to watch", async () => {
    const { orgId } = await createOrg({ actorUserId: "owner", name: "No Area Co" });
    await chooseIndustry({ actorUserId: "owner", orgId, industry: "hvac" });
    await expect(
      saveBasics({ actorUserId: "owner", orgId, name: "No Area Co", timezone: "America/Chicago" }),
    ).rejects.toMatchObject({ code: "VALIDATION" });
  }, 60_000);

  it("non-roofing basics with a valid ZIP: onboarding continues and says exactly why Lead Finder can't scan yet (schema-aware)", async () => {
    const { orgId } = await createOrg({ actorUserId: "owner", name: "Cool Air" });
    await chooseIndustry({ actorUserId: "owner", orgId, industry: "hvac" });
    const state = await saveBasics({ actorUserId: "owner", orgId, name: "Cool Air", timezone: "America/Chicago", zip: "75201" });
    expect(state.step).toBe("data");
    expect(state.serviceAreaSummary).toBe("Dallas County, TX");
    const profile = await getBusinessProfile({ actorUserId: "owner", orgId });
    // Deterministic by the schema actually present, never "either outcome passes".
    const def = (await ownerQuery<{ d: string }>("SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'business_profiles_vertical_check'"))[0]!.d;
    if (def.includes("'hvac'")) {
      expect(profile).toMatchObject({ vertical: "hvac", status: "reviewed" });
      expect(state.leadFinder.status).toBe("ready");
    } else {
      expect(profile).toBeNull();
      expect(state.leadFinder.status).toBe("pending_database_update");
      expect(state.leadFinder.message).toBe("Lead Finder isn't switched on for HVAC on this Nodwright server yet. Your business name, time zone and service area are saved, and Lead Finder setup can finish once it is switched on.");
    }
  }, 60_000);

  it("the baseline test schema is pre-0068: a manual non-roofing profile save is refused with an actionable CONFLICT, not a raw database error", async () => {
    const def = (await ownerQuery<{ d: string }>("SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'business_profiles_vertical_check'"))[0]!.d;
    expect(def).not.toContain("'hvac'"); // proves the branch above is exercised in this suite
    const { orgId } = await createOrg({ actorUserId: "owner", name: "Manual HVAC" });
    await chooseIndustry({ actorUserId: "owner", orgId, industry: "hvac" });
    await expect(
      saveBusinessProfile({ actorUserId: "owner", orgId, profile: { vertical: "hvac", website: "", services: ["ac repair"], idealCustomer: "", serviceArea: { states: ["TX"], counties: [], center: null }, settings: { radiusMiles: 15, lookbackDays: 30, minScore: 30, monthlyDataCostCents: 0 } } }),
    ).rejects.toMatchObject({ code: "CONFLICT", message: "Lead Finder isn't switched on for HVAC on this Nodwright server yet. Nothing on this form was saved.", details: { reason: "schema_pending", migration: "0068" } });
  }, 60_000);

  it("a missing service area is refused before anything is written (no half-advanced onboarding)", async () => {
    const { orgId } = await createOrg({ actorUserId: "owner", name: "Half Co" });
    await chooseIndustry({ actorUserId: "owner", orgId, industry: "roofing" });
    const before = await getOnboardingState({ actorUserId: "owner", orgId });
    await expect(saveBasics({ actorUserId: "owner", orgId, name: "Renamed", timezone: "America/Chicago" })).rejects.toMatchObject({ code: "VALIDATION" });
    const after = await getOnboardingState({ actorUserId: "owner", orgId });
    expect(after.step).toBe(before.step);
    expect(after.orgName).toBe(before.orgName);
    expect(after.timezone).toBe(before.timezone);
    expect(after.leadFinder.status).toBe("needs_service_area");
  }, 60_000);

  it("a plan without Lead Finder: basics succeed with nothing half-written, and readiness says it is the plan, not a database update (finding F2)", async () => {
    process.env.SCOUT_PLAN_CATALOG = JSON.stringify([
      { id: "starter", label: "Starter", features: ["core_agents", "chat", "crm", "finance"], limits: { seats: 5, tasks: 500, "scout.opportunities": 0, "scout.prospect_rows": 0, routines: 1, "routine.runs": 62 } },
      { id: "growth", label: "Growth", features: ["core_agents", "chat", "crm", "finance"], limits: { seats: 15, tasks: 5000, "scout.opportunities": 0, "scout.prospect_rows": 0, routines: 5, "routine.runs": 310 } },
      { id: "scout_pro", label: "Pro", features: ["core_agents", "chat", "crm", "finance", "scout"], limits: { seats: 15, tasks: 5000, "scout.opportunities": 500, "scout.prospect_rows": 5000, routines: 10, "routine.runs": 1000 } },
    ]);
    resetPlanCatalogCache();
    try {
      const { orgId } = await createOrg({ actorUserId: "owner", name: "Books Co" });
      await chooseIndustry({ actorUserId: "owner", orgId, industry: "general" }); // general's trial plan is growth
      const state = await saveBasics({ actorUserId: "owner", orgId, name: "Books Co", timezone: "America/Denver", zip: "80202" });
      expect(state).toMatchObject({ step: "data", orgName: "Books Co", timezone: "America/Denver", serviceAreaSummary: "Denver County, CO" });
      expect(state.leadFinder).toEqual({ status: "needs_plan", message: "Lead Finder isn't included in the Growth plan. See plans in Billing to add it." });
    } finally {
      delete process.env.SCOUT_PLAN_CATALOG;
      resetPlanCatalogCache();
    }
  }, 60_000);

  it("quickstart (the default self-serve path) keeps the service area for a non-roofing trade (finding F3)", async () => {
    const { orgId } = await createOrg({ actorUserId: "owner", name: "Quick Air" });
    const state = await quickstartBusiness({ actorUserId: "owner", orgId, name: "Quick Air", industry: "hvac", timezone: "America/Chicago", zip: "75201" });
    expect(state.serviceAreaSummary).toBe("Dallas County, TX");
    expect(state.leadFinder.status).toBe("pending_database_update");
  }, 60_000);

  it("finishing Lead Finder setup while the trade is not switched on says why and changes nothing (finding F4; the post-0068 path is exercised on a migrated database by scripts/audit-onboarding-transition.ts)", async () => {
    const { orgId } = await createOrg({ actorUserId: "owner", name: "Later Air" });
    await chooseIndustry({ actorUserId: "owner", orgId, industry: "hvac" });
    await saveBasics({ actorUserId: "owner", orgId, name: "Later Air", timezone: "America/Chicago", zip: "75201" });
    await expect(finishLeadFinderSetup({ actorUserId: "owner", orgId })).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringMatching(/isn't switched on for HVAC/) });
    expect(await getBusinessProfile({ actorUserId: "owner", orgId })).toBeNull();
  }, 60_000);

  it("roofing with a valid ZIP is ready", async () => {
    const { orgId } = await createOrg({ actorUserId: "owner", name: "Roof Ready" });
    await chooseIndustry({ actorUserId: "owner", orgId, industry: "roofing" });
    const state = await saveBasics({ actorUserId: "owner", orgId, name: "Roof Ready", timezone: "America/Chicago", zip: "75201" });
    expect(state.leadFinder.status).toBe("ready");
    expect(state.serviceAreaSummary).toBe("Dallas County, TX");
  }, 60_000);

  it("the DEMO sample refuses to run while the Lead Engine flag is off", async () => {
    const { orgId } = await createOrg({ actorUserId: "owner", name: "Flag Off Co" });
    await chooseIndustry({ actorUserId: "owner", orgId, industry: "roofing" });
    await saveBasics({ actorUserId: "owner", orgId, name: "Flag Off Co", timezone: "America/Chicago", zip: "75201" });
    await expect(loadDemoData({ actorUserId: "owner", orgId })).rejects.toMatchObject({ code: "CONFLICT" });
  }, 60_000);

  it("pest control DEMO imports sample customers without storm signals and never fakes matches", async () => {
    const { orgId } = await createOrg({ actorUserId: "owner", name: "Bug Off" });
    await chooseIndustry({ actorUserId: "owner", orgId, industry: "pest_control" });
    await saveBasics({ actorUserId: "owner", orgId, name: "Bug Off", timezone: "America/Chicago", zip: "75201" });
    const demo = await enableDemoAndLoad(orgId);
    expect(demo.prospects).toBeGreaterThan(0);
    expect(demo.signals).toBe(0);
    expect(demo.leads).toBe(0);
    // Pre-0068 the profile cannot save so the scan is pending; post-0068 the
    // pest pack runs and simply finds no pest-pressure signals in the sample.
    if (!demo.scanPending) {
      expect(demo.leads).toBe(0);
      // Not a bare "0 leads" dead end: the result says why and what to do next.
      expect(demo.note).toMatch(/expected, not an error/);
    }
  }, 60_000);

  it("hvac DEMO loads storm data; the scan writes leads once 0046+0069+0068 land", async () => {
    // Pre-migration: prospects and storm reports import, the scan reports
    // pending (profile CHECK and/or opportunities CHECK refuse). Post-
    // migration: leads > 0. Either way nothing throws at the new user.
    const { orgId } = await createOrg({ actorUserId: "owner", name: "Cool Air Demo" });
    await chooseIndustry({ actorUserId: "owner", orgId, industry: "hvac" });
    await saveBasics({ actorUserId: "owner", orgId, name: "Cool Air Demo", timezone: "America/Chicago", zip: "75201" });
    const demo = await enableDemoAndLoad(orgId);
    expect(demo.prospects).toBeGreaterThan(0);
    expect(demo.signals).toBe(6);
    if (demo.scanPending) {
      expect(demo.leads).toBe(0);
    } else {
      expect(demo.leads).toBeGreaterThan(0);
    }
  }, 60_000);

  it("qualification questions come from the vertical's pack — no more roofing-only 500", async () => {
    const { orgId } = await createOrg({ actorUserId: "owner", name: "Qual Questions" });
    await withTenant(orgId, async (tx) => {
      // Roofing keeps the legacy registry questions with their exact ids —
      // answered qualifications in the wild reference them.
      const roofing = await qualificationQuestionsFor(tx, "roofing");
      expect(roofing.length).toBeGreaterThanOrEqual(3);
      expect(roofing.map((q) => q.id)).toContain("owns_property");

      // Every other pack derives stable q0…qN ids from its questions.
      const hvac = await qualificationQuestionsFor(tx, "hvac");
      expect(hvac.length).toBeGreaterThanOrEqual(3);
      expect(hvac.map((q) => q.id)).toEqual(hvac.map((_, i) => `q${i}`));
      expect(hvac.every((q) => q.question.length > 0)).toBe(true);

      // Plumbing now has its own pack — its questions resolve too.
      const plumbing = await qualificationQuestionsFor(tx, "plumbing");
      expect(plumbing.length).toBeGreaterThanOrEqual(3);

      // Unknown verticals degrade to an empty list instead of throwing.
      expect(await qualificationQuestionsFor(tx, "underwater_basket_weaving")).toEqual([]);
    });
  });
});
