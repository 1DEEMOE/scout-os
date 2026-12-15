/**
 * Phase 2 P0: mandatory suppression must not depend on optional feature flags.
 * Written FIRST against the unmodified code to prove the bypass, kept as the regression test.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { closePool, withTenant, type Tx } from "@wos/db";
import { authorizeOutbound, prepareCall, createOrg, quickstartBusiness, resetMockSms, resetSmsPorts, sendSmsGuarded, setSmsPortForTests, attestSmsRegistration, recordSmsConsent, type SmsPort } from "../src/index";
import { systemRecordSmsStop } from "../src/speed/service";
import { suppressionList } from "@wos/db";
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
    await expect(tx((t) => sendSmsGuarded(t, orgId, LINE, { to: CUSTOMER, body: "Hi there", purpose: "customer_requested", idempotencyKey: "k1" }))).rejects.toThrow();
    expect(sent).toHaveLength(0);
  });
  it("the same holds with the flags ON (control)", async () => {
    process.env.WOS_FLAG_COMPLIANCE_RECEIPT = "1";
    await tx((t) => systemRecordSmsStop(t, orgId, CUSTOMER));
    await expect(tx((t) => sendSmsGuarded(t, orgId, LINE, { to: CUSTOMER, body: "Hi there", purpose: "customer_requested", idempotencyKey: "k2" }, { templateId: "t", senderId: "s", timezone: "America/Chicago", basis: "inbound_customer", recordedAt: new Date().toISOString() }))).rejects.toThrow();
    expect(sent).toHaveLength(0);
  });
  it("a number that is NOT stopped still sends with the flags off (no legitimate behaviour removed)", async () => {
    await tx((_t) => recordSmsConsent({ actorUserId: "owner", orgId, phone: CUSTOMER, evidence: "form" }).then(() => undefined)).catch(() => undefined);
    await recordSmsConsent({ actorUserId: "owner", orgId, phone: CUSTOMER, evidence: "checkbox on the booking form" });
    await tx((t) => sendSmsGuarded(t, orgId, LINE, { to: CUSTOMER, body: "Your appointment is tomorrow.", purpose: "customer_requested", idempotencyKey: "k3" }));
    expect(sent).toHaveLength(1);
  });
});

describe("authorizeOutbound and voice preparation: suppression is mandatory, receipts are optional", () => {
  const intent = (channel: "sms" | "email" | "call", recipient: string) => ({ channel, recipient, body: "Hello STOP HELP", templateId: "t", senderId: "s", timezone: "America/Chicago", basis: "stored" as const, recordedAt: new Date().toISOString() });
  it("flag OFF: a STOPped phone is refused by authorizeOutbound for sms and for call (it used to return allowed:true)", async () => {
    await tx((t) => systemRecordSmsStop(t, orgId, CUSTOMER));
    for (const ch of ["sms", "call"] as const) {
      const d = await tx((t) => authorizeOutbound(t, orgId, "owner", intent(ch, CUSTOMER)));
      expect(d).toMatchObject({ allowed: false, reason: "opted_out" });
    }
  });
  it("flag OFF: a suppressed email is refused by authorizeOutbound; an unlisted one is still allowed (optional layer stays off)", async () => {
    await tx((t) => t.insert(suppressionList).values({ tenantId: orgId, channel: "email", value: "pat@example.com", reason: "opt_out", addedBy: "test" }));
    expect(await tx((t) => authorizeOutbound(t, orgId, "owner", intent("email", "Pat@Example.com")))).toMatchObject({ allowed: false, reason: "opted_out" });
    expect(await tx((t) => authorizeOutbound(t, orgId, "owner", intent("email", "other@example.com")))).toMatchObject({ allowed: true, enforced: false });
  });
  it("prepareCall: a text STOP blocks the call preparation with the flag off AND on (shared phone key, cross-channel)", async () => {
    await tx((t) => systemRecordSmsStop(t, orgId, CUSTOMER));
    for (const flag of [undefined, "1"]) {
      if (flag) process.env.WOS_FLAG_COMPLIANCE_RECEIPT = flag; else delete process.env.WOS_FLAG_COMPLIANCE_RECEIPT;
      await expect(prepareCall({ actorUserId: "owner", orgId, to: "(312) 555-0100", templateId: "t" })).rejects.toMatchObject({ code: "CONFLICT" });
    }
  });
  it("optional features cannot disable suppression: toggling every optional flag leaves the STOP in force", async () => {
    await tx((t) => systemRecordSmsStop(t, orgId, CUSTOMER));
    for (const [rec, caps] of [["", ""], ["1", ""], ["", "1"], ["1", "1"]] as const) {
      if (rec) process.env.WOS_FLAG_COMPLIANCE_RECEIPT = rec; else delete process.env.WOS_FLAG_COMPLIANCE_RECEIPT;
      if (caps) process.env.WOS_FLAG_USAGE_CAPS = caps; else delete process.env.WOS_FLAG_USAGE_CAPS;
      await expect(tx((t) => sendSmsGuarded(t, orgId, LINE, { to: CUSTOMER, body: "Hello STOP HELP", idempotencyKey: `m${rec}${caps}`, purpose: "customer_requested" }, { templateId: "t", senderId: "s", timezone: "America/Chicago", basis: "stored", recordedAt: new Date().toISOString() }))).rejects.toThrow();
    }
    expect(sent).toHaveLength(0);
  });
});

describe("quiet hours are mandatory with the receipts flag OFF (SEC-05)", () => {
  const THREE_AM_CHICAGO = new Date("2026-06-15T08:00:00Z"); // 03:00 CDT
  it("sendSmsGuarded blocks a 3am text and authorizeOutbound refuses it", async () => {
    await recordSmsConsent({ actorUserId: "owner", orgId, phone: CUSTOMER, evidence: "checkbox on the booking form" });
    await expect(
      tx((t) =>
        sendSmsGuarded(
          t, orgId, LINE,
          { to: CUSTOMER, body: "Your appointment is tomorrow.", purpose: "sales_followup", idempotencyKey: "quiet-1" },
          { templateId: "t", senderId: "s", timezone: "America/Chicago", basis: "stored", now: THREE_AM_CHICAGO },
        ),
      ),
    ).rejects.toMatchObject({ reason: "quiet_hours" });
    expect(sent).toHaveLength(0);
    const d = await tx((t) =>
      authorizeOutbound(t, orgId, "owner", {
        channel: "sms", recipient: CUSTOMER, body: "Hello STOP HELP", templateId: "t", senderId: "s",
        timezone: "America/Chicago", basis: "stored", recordedAt: new Date().toISOString(), now: THREE_AM_CHICAGO,
      }),
    );
    expect(d).toMatchObject({ allowed: false, reason: "quiet_hours" });
  });
});
