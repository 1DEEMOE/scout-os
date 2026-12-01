import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closePool } from "@wos/db";
import {
  applyCommercialMail,
  buildRfc822,
  createOrg,
  readUnsubscribeToken,
  setPostalAddress,
  suppressCommercialRecipient,
} from "../src/index";
import { resetDb, seedUser } from "../../db/test/helpers";

beforeEach(async () => {
  await resetDb();
  await seedUser("owner", "owner@example.test");
});

afterAll(async () => {
  await closePool();
});

describe("commercial email", () => {
  it("refuses a send with no postal address and adds List-Unsubscribe when one is saved", async () => {
    const { orgId } = await createOrg({ actorUserId: "owner", name: "Mail Co" });
    expect(() => applyCommercialMail("Your estimate", { postalAddress: null, tenantId: orgId, email: "a@example.test" })).toThrow(/postal address/);
    await setPostalAddress({ actorUserId: "owner", orgId, address: "100 Main Street, Austin, TX 78701" });
    const mail = applyCommercialMail("Your estimate", { postalAddress: "100 Main Street, Austin, TX 78701", tenantId: orgId, email: "A@Example.test" });
    expect(mail.text).toContain("100 Main Street, Austin, TX 78701");
    expect(mail.text).toContain("Unsubscribe:");
    expect(mail.headers["List-Unsubscribe"]).toMatch(/^<http:\/\/localhost:3000\/unsubscribe\?token=/);
    expect(mail.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    const raw = buildRfc822({ to: ["a@example.test"], subject: "Estimate", body: mail.text, messageId: "<m@test>", listUnsubscribe: mail.listUnsubscribe });
    const decoded = Buffer.from(raw, "base64url").toString("utf8");
    expect(decoded).toContain("List-Unsubscribe:");
    expect(decoded).toContain("List-Unsubscribe-Post: List-Unsubscribe=One-Click");
    const token = new URL(mail.listUnsubscribe).searchParams.get("token")!;
    expect(readUnsubscribeToken(token)?.email).toBe("a@example.test");
    expect((await suppressCommercialRecipient(token)).ok).toBe(true);
    expect((await suppressCommercialRecipient(token)).ok).toBe(true);
    expect(readUnsubscribeToken("nope")).toBeNull();
  });
});
