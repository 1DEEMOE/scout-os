import { afterEach, describe, expect, it } from "vitest";
import { connectHubSpot, connectStripe } from "../src";

// Private staging must never attach a real payment or CRM account, even if an owner pastes a valid-looking key.
// The guard runs before any database access, so these need no organization.
describe("private staging connector block", () => {
  const prev = process.env.WOS_STAGING_GATE;
  afterEach(() => { if (prev === undefined) delete process.env.WOS_STAGING_GATE; else process.env.WOS_STAGING_GATE = prev; });

  it("refuses a Stripe key while the staging gate is on", async () => {
    process.env.WOS_STAGING_GATE = "on";
    await expect(connectStripe({ actorUserId: "u", orgId: "o", secretKey: "sk_test_abcdef123456" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("refuses a HubSpot token while the staging gate is on", async () => {
    process.env.WOS_STAGING_GATE = "on";
    await expect(connectHubSpot({ actorUserId: "u", orgId: "o", accessToken: "pat-na1-0123456789", label: "x" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
