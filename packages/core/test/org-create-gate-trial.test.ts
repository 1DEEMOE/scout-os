import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { closePool, organizations, withTenant } from "@wos/db";
import { eq } from "drizzle-orm";
import { applyPlan, createOrg, createOrgForUser, entitlementsIn } from "../src/index";
import { resetDb, seedUser } from "../../db/test/helpers";

/** SEC-01: org.create gate + cap, and trial expiry. */
describe("org creation gate (SEC-01)", () => {
  beforeEach(async () => {
    await resetDb();
    await seedUser("owner", "owner@example.test");
    await seedUser("admin", "admin@example.test");
    delete process.env.WOS_SELF_SERVE_SIGNUP;
    delete process.env.WOS_PLATFORM_ADMIN_USER_IDS;
  });
  afterEach(() => {
    delete process.env.WOS_SELF_SERVE_SIGNUP;
    delete process.env.WOS_PLATFORM_ADMIN_USER_IDS;
  });
  afterAll(async () => {
    await closePool();
  });

  it("refuses when self-serve is closed", async () => {
    await expect(createOrgForUser({ actorUserId: "owner", name: "Nope Co" })).rejects.toThrow(/isn't open yet/);
  });

  it("caps owned workspaces at 3 when self-serve is open", async () => {
    process.env.WOS_SELF_SERVE_SIGNUP = "1";
    for (let i = 0; i < 3; i++) await createOrgForUser({ actorUserId: "owner", name: `Co ${i}` });
    await expect(createOrgForUser({ actorUserId: "owner", name: "Co 4" })).rejects.toThrow(/already run 3 workspaces/);
  });

  it("platform admins are exempt from gate and cap", async () => {
    process.env.WOS_PLATFORM_ADMIN_USER_IDS = "admin";
    for (let i = 0; i < 4; i++) await createOrgForUser({ actorUserId: "admin", name: `Client ${i}` });
  });
});

describe("trial expiry (SEC-01)", () => {
  beforeEach(async () => {
    await resetDb();
    await seedUser("owner", "owner@example.test");
  });
  afterAll(async () => {
    await closePool();
  });

  it("trial grant stamps an end date; past it, entitlements fall back to base", async () => {
    const { orgId } = await createOrg({ actorUserId: "owner", name: "Trial Co" });
    const start = new Date("2026-12-01T00:00:00Z");
    await withTenant(orgId, (tx) =>
      applyPlan(tx, orgId, "scout_pro", { type: "system", id: "test" }, "trial", { trial: true, now: start }),
    );
    const during = await withTenant(orgId, (tx) => entitlementsIn(tx, orgId, new Date("2026-12-10T00:00:00Z")));
    expect(during.plan.id).toBe("scout_pro");
    expect(during.trialExpired).toBe(false);
    expect(during.trialEndsAt?.toISOString()).toBe("2026-12-15T00:00:00.000Z");

    const after = await withTenant(orgId, (tx) => entitlementsIn(tx, orgId, new Date("2026-12-16T00:00:00Z")));
    expect(after.plan.id).toBe("starter");
    expect(after.trialExpired).toBe(true);
  });

  it("re-applying the same trial does not extend it; a paid grant clears expiry", async () => {
    const { orgId } = await createOrg({ actorUserId: "owner", name: "Trial Co" });
    const start = new Date("2026-12-01T00:00:00Z");
    await withTenant(orgId, (tx) => applyPlan(tx, orgId, "growth", { type: "system", id: "test" }, "trial", { trial: true, now: start }));
    await withTenant(orgId, (tx) =>
      applyPlan(tx, orgId, "growth", { type: "system", id: "test" }, "trial again", { trial: true, now: new Date("2026-12-10T00:00:00Z") }),
    );
    const [org] = await withTenant(orgId, (tx) =>
      tx.select({ ends: organizations.planTrialEndsAt }).from(organizations).where(eq(organizations.id, orgId)),
    );
    expect(org?.ends?.toISOString()).toBe("2026-12-15T00:00:00.000Z");

    await withTenant(orgId, (tx) => applyPlan(tx, orgId, "growth", { type: "system", id: "stripe" }, "subscription active"));
    const ent = await withTenant(orgId, (tx) => entitlementsIn(tx, orgId, new Date("2027-06-01T00:00:00Z")));
    expect(ent.plan.id).toBe("growth");
    expect(ent.trialEndsAt).toBeNull();
    expect(ent.trialExpired).toBe(false);
  });
});
