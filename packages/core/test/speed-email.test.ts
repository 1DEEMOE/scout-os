import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closePool, withTenant } from "@wos/db";
import {
  approveAllTemplates,
  createOrg,
  ingestLead,
  quickstartBusiness,
  setPostalAddress,
} from "../src/index";
import { findLeadByExternalKey, fulfillSpeedApproval } from "../src/speed/service";
import { resetDb, seedUser } from "../../db/test/helpers";

/**
 * Audit 2026-12-14 (SEC-06): email-channel speed-to-lead recorded "sent"
 * with no dispatch at all (approval fulfillment skipped the send). Email
 * must now really dispatch (mock-labelled when no provider is configured)
 * or record blocked with the reason.
 */
let orgId: string;
const noon = new Date("2026-06-15T17:00:00Z");

beforeEach(async () => {
  await resetDb();
  await seedUser("owner", "owner@example.test");
  orgId = (await createOrg({ actorUserId: "owner", name: "Northside Nails" })).orgId;
  await quickstartBusiness({ actorUserId: "owner", orgId, name: "Northside Nails", industry: "nail_salon", timezone: "America/Chicago" });
  await approveAllTemplates({ actorUserId: "owner", orgId });
});

afterAll(async () => {
  delete process.env.APP_ORIGIN;
  await closePool();
});

async function queuedEmailLead(key: string) {
  const lead = await ingestLead({
    actorUserId: "owner", orgId, source: "web_form", externalKey: key,
    name: "Ana", email: "ana@example.test", timezone: "America/Chicago", now: noon,
    customBody: "Hi Ana, thanks for reaching out. We can see you Tuesday.",
  });
  expect(lead.outcome).toBe("queued");
  return lead;
}

describe("speed-to-lead email channel", () => {
  it("blocks honestly when commercial mail cannot be sent (no postal address)", async () => {
    const queued = await queuedEmailLead("email-1");
    await withTenant(orgId, (tx) => fulfillSpeedApproval(tx, orgId, queued.id, noon));
    const after = await withTenant(orgId, (tx) => findLeadByExternalKey(tx, "email-1"));
    expect(after?.outcome).toBe("blocked");
    expect(after?.blockReason).toBe("no_postal_address");
    expect(after?.firstResponseAt).toBeUndefined();
  });

  it("dispatches through the mail gateway and labels the mock send", async () => {
    process.env.APP_ORIGIN = "https://app.example.test";
    await setPostalAddress({ actorUserId: "owner", orgId, address: "100 Main Street, Austin, TX 78701" });
    const queued = await queuedEmailLead("email-2");
    await withTenant(orgId, (tx) => fulfillSpeedApproval(tx, orgId, queued.id, noon));
    const after = await withTenant(orgId, (tx) => findLeadByExternalKey(tx, "email-2"));
    expect(after?.outcome).toBe("sent");
    expect(after?.mock).toBe(true); // no live mail provider in tests — labelled, not hidden
    expect(after?.firstResponseAt).toBeTruthy();
  });
});
