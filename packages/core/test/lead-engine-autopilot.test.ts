import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  autopilotStatus,
  configureEngine,
  createOrg,
  decideApproval,
  FLAGS,
  importProspects,
  inviteMember,
  listOpportunities,
  MockLedger,
  MockModelProvider,
  mockTools,
  ModelRouter,
  readAttributionOrigin,
  recordPermission,
  recordSmsConsent,
  resetSmsPorts,
  reviewBusinessProfile,
  runAutopilotPass,
  runEngineScan,
  saveBusinessProfile,
  scoutTools,
  setAgentsPaused,
  setFeatureFlag,
  setSmsPortForTests,
  stopBoss,
  ToolRegistry,
  uploadStormReports,
} from "../src/index";
import { resetDb, seedUser } from "../../db/test/helpers";
import { auditActions } from "./engine-helpers";
import type { OutboundSms } from "../src/speed/sms";

/**
 * Batch 6 / M22 — the §18 autopilot. These tests pin the product law on the
 * engine's most autonomous surface: the pass is BOUNDED (a hard cap per
 * pass, a 72-hour re-approach lockout), every card is PLAN-VERSION-BOUND
 * (engine config + ICP version + reviewed profile), the pause switch and
 * the flag stop it before it touches anything, it PREPARES approvals and
 * never sends, and the choke point re-checks consent and quiet hours at the
 * send boundary.
 */

const OWNER = "ap-owner";
const MEMBER = "ap-member";
const OUTSIDER = "ap-outsider";
const ANA_PHONE = "+13145550101";
// 2026-11-04T00:00:00Z = 18:00 in Chicago — inside both texting windows.
const NOW = new Date("2026-11-04T00:00:00Z");

let orgId: string;
const sentTexts: OutboundSms[] = [];

const SPC = `Time,F_Scale,Location,County,State,Lat,Lon,Comments
2310,UNK,3 N Plano,Collin,TX,33.06,-96.70,Brief tornado reported by trained spotter. (FWD)
Time,Speed,Location,County,State,Lat,Lon,Comments
2200,65,Mesquite,Dallas,TX,32.77,-96.60,Measured gust. (FWD)
Time,Size,Location,County,State,Lat,Lon,Comments
2105,175,2 W Richardson,Dallas,TX,32.95,-96.76,Golf ball size hail. (FWD)
`;
const PROSPECTS = `name,email,phone,address,city,county,state,zip,lat,lon
Ana Diaz,ana@example.test,${ANA_PHONE},1 Elm St,Richardson,Dallas,TX,75080,32.96,-96.74
Ben Ode,,,2 Oak St,Mesquite,Dallas,TX,75149,,,
`;
const PROFILE = {
  vertical: "roofing",
  services: ["Roof inspection"],
  idealCustomer: "Homeowners",
  serviceArea: { states: [], counties: [{ state: "TX", county: "Dallas County" }], center: null },
  settings: { radiusMiles: 10, lookbackDays: 30, minScore: 30 },
};

async function ready() {
  await saveBusinessProfile({ actorUserId: OWNER, orgId, profile: PROFILE });
  await reviewBusinessProfile({ actorUserId: OWNER, orgId });
  await uploadStormReports({ actorUserId: OWNER, orgId, csv: SPC, reportDay: "2026-11-01" });
  await importProspects({ actorUserId: OWNER, orgId, csv: PROSPECTS, label: "Past customers", usageRights: "Our own customer list from past jobs.", attest: true });
}

/** A scanned workspace where Ana is HOT with permission on both channels. */
async function hotWorkspace() {
  await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
  await ready();
  await recordPermission({ actorUserId: OWNER, orgId, email: "ana@example.test", basis: "existing_customer", evidence: "Past roofing job in 2025" });
  await recordSmsConsent({ actorUserId: OWNER, orgId, phone: ANA_PHONE, evidence: "Web form opt-in" });
  await runEngineScan({ actorUserId: OWNER, orgId }, NOW);
}

beforeEach(async () => {
  await resetDb();
  process.env[FLAGS.complianceReceipt] = "1";
  sentTexts.length = 0;
  setSmsPortForTests({
    mock: true,
    async send(msg) {
      sentTexts.push(msg);
      return { sid: `SM_test_${sentTexts.length}`, mock: true };
    },
  });
  for (const u of [OWNER, MEMBER, OUTSIDER]) await seedUser(u, `${u}@example.test`);
  configureEngine({
    router: new ModelRouter([new MockModelProvider(() => ({}))], "mock"),
    tools: new ToolRegistry().register(...mockTools(new MockLedger()), ...scoutTools()),
    retryBaseSeconds: 1,
  });
  orgId = (await createOrg({ actorUserId: OWNER, name: "Autopilot Co" })).orgId;
  await inviteMember({ actorUserId: OWNER, orgId, email: `${MEMBER}@example.test`, role: "member" });
});

afterEach(() => {
  resetSmsPorts();
  delete process.env[FLAGS.complianceReceipt];
});

afterAll(async () => {
  await stopBoss();
});

describe("autopilot pass (§18)", () => {
  it("prepares a plan-version-bound approval card for the hot opportunity — and never sends", async () => {
    await hotWorkspace();
    const pass = await runAutopilotPass({ actorUserId: OWNER, orgId }, NOW);
    expect(pass.status).toBe("ran");
    // Only Ana qualifies: Ben has no email, no permission, no phone.
    expect(pass.candidates).toBe(1);
    expect(pass.prepared).toHaveLength(1);
    expect(pass.prepared[0]!.prospectName).toBe("Ana Diaz");
    // §18: the card names the exact plan it was prepared under.
    expect(pass.plan).not.toBeNull();
    expect(pass.plan!.packId).toBe("roofing");
    expect(pass.plan!.profileReviewedAt).toBeTruthy();
    expect(pass.plan!.icpVersion).toBeNull(); // none saved yet — recorded, not invented
    // Nothing went out. The pass PREPARES; a person approves.
    expect(sentTexts).toHaveLength(0);
    const actions = await auditActions(orgId);
    expect(actions.map((a) => a.action)).toContain("lead_engine.autopilot.pass");
    // The pass summary is there for the UI's "what the autopilot did" line.
    const status = await autopilotStatus({ actorUserId: OWNER, orgId });
    expect(status.lastPass?.prepared).toBe(1);
    expect(status.lastPass?.candidates).toBe(1);
  });

  it("is bounded: a second pass never stacks another card on the same lead", async () => {
    await hotWorkspace();
    const first = await runAutopilotPass({ actorUserId: OWNER, orgId }, NOW);
    expect(first.prepared).toHaveLength(1);
    const second = await runAutopilotPass({ actorUserId: OWNER, orgId }, NOW);
    expect(second.prepared).toHaveLength(0);
    expect(second.skipped.approval_pending).toBe(1);
  });

  it("the global pause switch stops the autopilot before it does any work", async () => {
    await hotWorkspace();
    await setAgentsPaused({ actorUserId: OWNER, orgId, paused: true });
    const pass = await runAutopilotPass({ actorUserId: OWNER, orgId }, NOW);
    expect(pass.status).toBe("paused");
    expect(pass.prepared).toHaveLength(0);
    await setAgentsPaused({ actorUserId: OWNER, orgId, paused: false });
    const resumed = await runAutopilotPass({ actorUserId: OWNER, orgId }, NOW);
    expect(resumed.status).toBe("ran");
    expect(resumed.prepared).toHaveLength(1);
  });

  it("stays quiet when the flag is off or the profile is unreviewed", async () => {
    await ready();
    expect((await runAutopilotPass({ actorUserId: OWNER, orgId }, NOW)).status).toBe("flag_off");
    // A second workspace with a saved-but-never-reviewed profile: the engine
    // does not act on a profile no person has signed off on.
    const org2 = (await createOrg({ actorUserId: OWNER, name: "Unreviewed Co" })).orgId;
    await setFeatureFlag({ actorUserId: OWNER, orgId: org2, flag: "lead_engine", enabled: true });
    await saveBusinessProfile({ actorUserId: OWNER, orgId: org2, profile: PROFILE });
    expect((await runAutopilotPass({ actorUserId: OWNER, orgId: org2 }, NOW)).status).toBe("profile_unreviewed");
  });

  it("is manager-only and tenant-scoped", async () => {
    await hotWorkspace();
    await expect(runAutopilotPass({ actorUserId: MEMBER, orgId }, NOW)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(runAutopilotPass({ actorUserId: OUTSIDER, orgId }, NOW)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("first-touch choke point (approve → boundary re-check → send)", () => {
  it("an approved card sends exactly once, with STOP/HELP, and engages the opportunity", async () => {
    await hotWorkspace();
    const pass = await runAutopilotPass({ actorUserId: OWNER, orgId }, NOW);
    const approvalId = pass.prepared[0]!.approvalId;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    try {
      const r = await decideApproval({ actorUserId: OWNER, orgId, approvalId, decision: "approve" });
      expect(r.status).toBe("approved");
    } finally {
      vi.useRealTimers();
    }
    expect(sentTexts).toHaveLength(1);
    expect(sentTexts[0]!.to).toBe(ANA_PHONE);
    expect(sentTexts[0]!.body).toMatch(/STOP/);
    expect(sentTexts[0]!.body).toContain("Autopilot Co");
    const opps = await listOpportunities({ actorUserId: OWNER, orgId });
    const ana = opps.find((o) => o.prospect.name === "Ana Diaz")!;
    expect(ana.stage).toBe("engaged");
    const actions = (await auditActions(orgId)).map((a) => a.action);
    expect(actions).toContain("lead_engine.first_touch.sent");
  });

  it("a rejected card sends nothing and the decision is audited", async () => {
    await hotWorkspace();
    const pass = await runAutopilotPass({ actorUserId: OWNER, orgId }, NOW);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    try {
      await decideApproval({ actorUserId: OWNER, orgId, approvalId: pass.prepared[0]!.approvalId, decision: "reject" });
    } finally {
      vi.useRealTimers();
    }
    expect(sentTexts).toHaveLength(0);
    const actions = (await auditActions(orgId)).map((a) => a.action);
    expect(actions).toContain("lead_engine.first_touch.rejected");
  });

  it("the boundary re-check blocks a send when consent was revoked after approval prep", async () => {
    await hotWorkspace();
    const pass = await runAutopilotPass({ actorUserId: OWNER, orgId }, NOW);
    const approvalId = pass.prepared[0]!.approvalId;
    // Consent disappears between preparation and approval — the card must not send.
    const { systemRecordSmsStop } = await import("../src/index");
    const { inOrg } = await import("../src/index");
    await inOrg(orgId, async (tx) => systemRecordSmsStop(tx, orgId, ANA_PHONE, NOW));
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    try {
      await decideApproval({ actorUserId: OWNER, orgId, approvalId, decision: "approve" });
    } finally {
      vi.useRealTimers();
    }
    expect(sentTexts).toHaveLength(0);
    const actions = (await auditActions(orgId)).map((a) => a.action);
    expect(actions).not.toContain("lead_engine.first_touch.sent");
    expect(actions.some((a) => a.startsWith("lead_engine.first_touch.") && a !== "lead_engine.first_touch.sent")).toBe(true);
  });
});

describe("attribution on the scanned opportunity (§21)", () => {
  it("imported prospects are generated; CRM-linked ones are assisted", async () => {
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "lead_engine", enabled: true });
    // A CRM contact with Ana's email — the import then links to it.
    const { inOrg } = await import("../src/index");
    const { contacts } = await import("@wos/db");
    await inOrg(orgId, async (tx) => {
      await tx.insert(contacts).values({ tenantId: orgId, name: "Ana Diaz", email: "ana@example.test", source: "inbox" });
    });
    await ready();
    await runEngineScan({ actorUserId: OWNER, orgId }, NOW);
    const opps = await listOpportunities({ actorUserId: OWNER, orgId });
    const ana = opps.find((o) => o.prospect.name === "Ana Diaz")!;
    const ben = opps.find((o) => o.prospect.name === "Ben Ode")!;
    expect(readAttributionOrigin(ana.explanation)).toBe("assisted");
    expect(readAttributionOrigin(ben.explanation)).toBe("generated");
  });
});

describe("the autopilot platform runner (worker tick)", () => {
  it("runs a pass for every flag-on workspace and skips the rest, with no member user", async () => {
    await hotWorkspace();
    // A second workspace with the flag on but no profile — a quiet skip.
    const OWNER2 = "ap-owner-2";
    await seedUser(OWNER2, `${OWNER2}@example.test`);
    const org2 = (await createOrg({ actorUserId: OWNER2, name: "Bare Co" })).orgId;
    await setFeatureFlag({ actorUserId: OWNER2, orgId: org2, flag: "lead_engine", enabled: true });
    // A third with the flag off — never even scanned.
    const OWNER3 = "ap-owner-3";
    await seedUser(OWNER3, `${OWNER3}@example.test`);
    await createOrg({ actorUserId: OWNER3, name: "Off Co" });

    const { runAutopilotAllTenants } = await import("../src/index");
    const result = await runAutopilotAllTenants({ now: NOW });
    expect(result.disabled).toBeUndefined();
    expect(result.tenantsScanned).toBe(2); // only flag-on workspaces
    expect(result.tenantsRun).toBe(1); // ours ran
    expect(result.skippedFlagOff).toBe(1); // bare co: profile unreviewed
    expect(result.errors).toBe(0);
    expect(result.cardsPrepared).toBe(1);
    // And the card exists for our org, as a card — never a send.
    expect(sentTexts).toHaveLength(0);
    const status = await autopilotStatus({ actorUserId: OWNER, orgId });
    expect(status.lastPass?.prepared).toBe(1);
  });

  it("reports disabled without DATABASE_URL_ADMIN", async () => {
    const admin = process.env.DATABASE_URL_ADMIN;
    const testAdmin = process.env.TEST_DATABASE_URL_ADMIN;
    delete process.env.DATABASE_URL_ADMIN;
    delete process.env.TEST_DATABASE_URL_ADMIN;
    try {
      const { runAutopilotAllTenants } = await import("../src/index");
      const result = await runAutopilotAllTenants({ now: NOW });
      expect(result.disabled).toBe(true);
      expect(result.tenantsScanned).toBe(0);
    } finally {
      if (admin !== undefined) process.env.DATABASE_URL_ADMIN = admin;
      if (testAdmin !== undefined) process.env.TEST_DATABASE_URL_ADMIN = testAdmin;
    }
  });
});
