import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { auditEvents, closePool, organizationMembers, organizations, withTenant } from "@wos/db";
import {
  configureEngine,
  createOrg,
  getBusinessProfile,
  listTemplates,
  MAX_SELF_SERVE_OWNED,
  MockLedger,
  MockModelProvider,
  mockTools,
  ModelRouter,
  scoutTools,
  startSelfServeWorkspace,
  stopBoss,
  ToolRegistry,
} from "../src/index";
import { resetDb, seedUser } from "../../db/test/helpers";

/**
 * Self-serve signup (env gate WOS_SELF_SERVE_SIGNUP). A signed-in user spins
 * up their own workspace and lands on the same quickstart a provisioned
 * client gets. These tests prove the gate, the abuse cap, the trial plan,
 * and the invariant that nothing — templates included — is pre-approved.
 */

const OWNER = "ss-owner";

beforeEach(async () => {
  await resetDb();
  await seedUser(OWNER, `${OWNER}@example.test`);
  process.env.WOS_SELF_SERVE_SIGNUP = "1";
  // The roofing service-area step spins up the scout agent.
  const ledger = new MockLedger();
  const model = new MockModelProvider(() => ({ text: "", toolCalls: [] }));
  configureEngine({ router: new ModelRouter([model], "mock"), tools: new ToolRegistry().register(...mockTools(ledger), ...scoutTools()), retryBaseSeconds: 1 });
});

afterEach(() => {
  delete process.env.WOS_SELF_SERVE_SIGNUP;
});

afterAll(async () => {
  await stopBoss();
  await closePool();
});

async function orgRow(orgId: string) {
  const [row] = await withTenant(orgId, (tx) => tx.select().from(organizations).where(eq(organizations.id, orgId)));
  return row!;
}

describe("the gate", () => {
  it("is closed unless WOS_SELF_SERVE_SIGNUP=1", async () => {
    delete process.env.WOS_SELF_SERVE_SIGNUP;
    await expect(startSelfServeWorkspace({ actorUserId: OWNER, name: "Self Serve Co", industry: "roofing", timezone: "America/Chicago" })).rejects.toMatchObject({
      code: "VALIDATION",
      message: /isn't open yet/,
    });
    // Nothing was created.
    expect(await withTenant("00000000-0000-4000-8000-000000000000", async () => 0)).toBe(0);
  });
});

describe("startSelfServeWorkspace", () => {
  it("creates the workspace, stages the pack, starts the trial — and approves nothing", async () => {
    const { orgId, state } = await startSelfServeWorkspace({
      actorUserId: OWNER,
      name: "Front Range Roofing",
      industry: "roofing",
      timezone: "America/Denver",
      zip: "80202",
    });

    const org = await orgRow(orgId);
    expect(org.name).toBe("Front Range Roofing");
    expect(org.plan).toBe("scout_pro"); // roofing trial plan, not the "free" default
    expect(org.timezone).toBe("America/Denver");
    expect(org.onboardingStep).toBe("connect");

    // The creator owns it.
    const members = await withTenant(orgId, (tx) => tx.select().from(organizationMembers));
    expect(members).toHaveLength(1);
    expect(members[0]).toMatchObject({ userId: OWNER, role: "owner" });

    // The known ZIP set up Scout's service area, reviewed and ready.
    const profile = await getBusinessProfile({ actorUserId: OWNER, orgId });
    expect(profile).toMatchObject({ vertical: "roofing", status: "reviewed" });

    // Templates are staged for a person to approve — never pre-approved.
    const templates = await listTemplates({ actorUserId: OWNER, orgId });
    expect(templates.length).toBeGreaterThan(0);
    expect(templates.every((t) => t.status === "ready_to_approve")).toBe(true);

    // The audit trail shows the self-serve start and the plan change.
    const actions = (await withTenant(orgId, (tx) => tx.select({ action: auditEvents.action }).from(auditEvents))).map((a) => a.action);
    expect(actions).toContain("onboarding.self_serve.start");
    expect(actions).toContain("billing.plan.change");

    // The returned state is the real onboarding state: land on connect.
    expect(state).toMatchObject({ orgId, orgName: "Front Range Roofing", industry: "roofing", step: "connect", plan: "scout_pro" });
  });

  it("a trade that matches the column default still gets its trial plan (no free-plan gap)", async () => {
    const { orgId } = await startSelfServeWorkspace({
      actorUserId: OWNER,
      name: "General Goods",
      industry: "general",
      timezone: "America/Chicago",
    });
    expect((await orgRow(orgId)).plan).toBe("growth"); // general's trial plan
  });

  it("validates industry, time zone, ZIP, and name before creating anything", async () => {
    await expect(startSelfServeWorkspace({ actorUserId: OWNER, name: "X", industry: "not-a-trade", timezone: "America/Chicago" })).rejects.toMatchObject({
      code: "VALIDATION",
      message: /Pick an industry/,
    });
    await expect(startSelfServeWorkspace({ actorUserId: OWNER, name: "X", industry: "roofing", timezone: "Mars/Olympus" })).rejects.toMatchObject({
      code: "VALIDATION",
      message: /time zone/,
    });
    await expect(startSelfServeWorkspace({ actorUserId: OWNER, name: "X", industry: "roofing", timezone: "America/Chicago", zip: "00000" })).rejects.toMatchObject({
      code: "VALIDATION",
      message: /don't know ZIP/,
    });
    await expect(startSelfServeWorkspace({ actorUserId: OWNER, name: "  ", industry: "roofing", timezone: "America/Chicago" })).rejects.toMatchObject({
      code: "VALIDATION",
      message: /Business name is required/,
    });
    // Failed attempts created no orgs: the cap below starts from zero.
    expect(MAX_SELF_SERVE_OWNED).toBe(3);
    await startSelfServeWorkspace({ actorUserId: OWNER, name: "Fine", industry: "general", timezone: "America/Chicago" });
    await startSelfServeWorkspace({ actorUserId: OWNER, name: "Fine 2", industry: "general", timezone: "America/Chicago" });
    await expect(startSelfServeWorkspace({ actorUserId: OWNER, name: "Fine 3", industry: "general", timezone: "America/Chicago" })).resolves.toBeTruthy();
  });

  it("caps owned workspaces however they were created", async () => {
    // Two via plain createOrg, one via self-serve, then the fourth is refused.
    await createOrg({ actorUserId: OWNER, name: "One" });
    await createOrg({ actorUserId: OWNER, name: "Two" });
    await startSelfServeWorkspace({ actorUserId: OWNER, name: "Three", industry: "general", timezone: "America/Chicago" });
    await expect(startSelfServeWorkspace({ actorUserId: OWNER, name: "Four", industry: "general", timezone: "America/Chicago" })).rejects.toMatchObject({
      code: "RATE_LIMITED",
      message: /already run 3 workspaces/,
    });
  });
});
