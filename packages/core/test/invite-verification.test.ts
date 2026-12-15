import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closePool } from "@wos/db";
import { createOrg, inviteMember, listMembers } from "../src/index";
import { ownerQuery, resetDb, seedUser } from "../../db/test/helpers";

/**
 * Audit 2026-12-14 (SEC-02): inviteMember direct-added any existing account
 * by email, verified or not — a pre-registered unverified account could
 * inherit an invite meant for the real inbox owner. Direct-add now requires
 * a verified email; everyone else gets the token invitation.
 */
let orgId: string;

beforeEach(async () => {
  await resetDb();
  await seedUser("owner", "owner@example.test");
  orgId = (await createOrg({ actorUserId: "owner", name: "Invite Co" })).orgId;
});

afterAll(async () => {
  await closePool();
});

describe("inviteMember email verification", () => {
  it("direct-adds a verified existing account", async () => {
    await seedUser("teammate", "teammate@example.test");
    const result = await inviteMember({ actorUserId: "owner", orgId, email: "teammate@example.test", role: "member" });
    expect(result.kind).toBe("member");
    const members = await listMembers({ actorUserId: "owner", orgId });
    expect(members.map((m) => m.email)).toContain("teammate@example.test");
  });

  it("sends a token invitation instead of direct-adding an unverified account", async () => {
    await ownerQuery("INSERT INTO users (id, name, email, email_verified) VALUES ('squatter', 'Squatter', 'victim@example.test', false)");
    const result = await inviteMember({ actorUserId: "owner", orgId, email: "victim@example.test", role: "admin" });
    expect(result.kind).toBe("invitation");
    const members = await listMembers({ actorUserId: "owner", orgId });
    expect(members.map((m) => m.email)).not.toContain("victim@example.test");
  });
});
