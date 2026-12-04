/**
 * Phase 2 P0: mandatory suppression must not depend on optional feature flags.
 * Written FIRST against the unmodified code to prove the bypass, kept as the regression test.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { closePool, withTenant, type Tx } from "@wos/db";
import { createOrg, quickstartBusiness, resetMockSms, resetSmsPorts, sendSmsGuarded, setSmsPortForTests, attestSmsRegistration, recordSmsConsent, type SmsPort } from "../src/index";
import { systemRecordSmsStop } from "../src/speed/service";
import { resetDb, seedUser } from "../../db/test/helpers";

const LINE = "+15559876543", CUSTOMER = "+13125550100";
let orgId: string, sent: { to: string; body: string }[];
const livePort: SmsPort = { mock: false, async send(m) { sent.push({ to: m.to, body: m.body }); return { sid: `SM_${sent.length}`, mock: false }; } };
const FLAG_VARS = ["WOS_FLAG_COMPLIANCE_RECEIPT", "WOS_FLAG_USAGE_CAPS"];
const saved: Record<string, string | undefined> = {};

beforeEach(async () => {
  for (const v of FLAG_VARS) { saved[v] = process.env[v]; delete process.env[v]; }
  await resetDb(); resetMockSms(); resetSmsPorts(); sent = [];
  delete process.env.TWILIO_FROM_NUMBER;
  setSmsPortForTests(livePort);
  await seedUser("owner", "owner@example.test");
  orgId = (await createOrg({ actorUserId: "owner", name: "Northside Nails" })).orgId;
  await quickstartBusiness({ actorUserId: "owner", orgId, name: "Northside Nails", industry: "nail_salon", timezone: "America/Chicago" });
  await attestSmsRegistration({ actorUserId: "owner", orgId, phone: LINE, status: "approved" });
});
afterEach(() => { setSmsPortForTests(undefined); for (const v of FLAG_VARS) { if (saved[v] === undefined) delete process.env[v]; else process.env[v] = saved[v]; } });
afterAll(async () => { await closePool(); });
const tx = <T,>(fn: (t: Tx) => Promise<T>) => withTenant(orgId, fn);

describe("a recorded STOP blocks the SMS chokepoint with every optional flag OFF", () => {
  it("flags unset: sendSmsGuarded to a STOPped number sends nothing", async () => {
    await tx((t) => systemRecordSmsStop(t, orgId, CUSTOMER));
    await expect(tx((t) => sendSmsGuarded(t, orgId, LINE, { to: CUSTOMER, body: "Hi there", idempotencyKey: "k1" }))).rejects.toThrow();
    expect(sent).toHaveLength(0);
  });
  it("the same holds with the flags ON (control)", async () => {
    process.env.WOS_FLAG_COMPLIANCE_RECEIPT = "1";
    await tx((t) => systemRecordSmsStop(t, orgId, CUSTOMER));
    await expect(tx((t) => sendSmsGuarded(t, orgId, LINE, { to: CUSTOMER, body: "Hi there", idempotencyKey: "k2" }, { templateId: "t", senderId: "s", timezone: "America/Chicago", basis: "inbound_customer", recordedAt: new Date().toISOString() }))).rejects.toThrow();
    expect(sent).toHaveLength(0);
  });
  it("a number that is NOT stopped still sends with the flags off (no legitimate behaviour removed)", async () => {
    await tx((t) => recordSmsConsent({ actorUserId: "owner", orgId, phone: CUSTOMER, evidence: "form" }).then(() => undefined)).catch(() => undefined);
    await recordSmsConsent({ actorUserId: "owner", orgId, phone: CUSTOMER, evidence: "checkbox on the booking form" });
    await tx((t) => sendSmsGuarded(t, orgId, LINE, { to: CUSTOMER, body: "Your appointment is tomorrow.", idempotencyKey: "k3" }));
    expect(sent).toHaveLength(1);
  });
});
