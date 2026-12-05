import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closePool, withTenant } from "@wos/db";
import {
  approveAllTemplates, attestSmsRegistration, createOrg, enableFrontDesk, expectedTwilioSignature, findLeadByExternalKey,
  ingestLead, quickstartBusiness, sendSmsGuarded, setSmsPortForTests, type SmsPort,
} from "@wos/core";
import { adminQuery, resetDb, seedUser } from "../../../packages/db/test/helpers";
import { POST as smsPost } from "../src/app/api/front-desk/[token]/sms/route";

const AUTH = "test_auth_token_123", BASE = "https://app.example.com", PHONE = "+13125550100", LINE = "+15559876543";
let orgId: string, token: string, sent: { to: string; body: string }[];
const livePort: SmsPort = { mock: false, async send(m) { sent.push(m); return { sid: `SM_${sent.length}`, mock: false }; } };
const ORIGINAL_AUTH = process.env.TWILIO_AUTH_TOKEN;

function req(params: Record<string, string>, badSig = false): Request {
  const url = `${BASE}/api/front-desk/${token}/sms`;
  return new Request(url, { method: "POST", body: new URLSearchParams(params).toString(), headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": badSig ? "AAAAbbbbCCCCddddEEEEffff0000=" : expectedTwilioSignature(AUTH, url, params) } });
}
const ctx = () => ({ params: Promise.resolve({ token }) });
const stopMsg = (sid: string, body = "STOP") => ({ MessageSid: sid, From: PHONE, To: LINE, Body: body });
const stopRows = () => adminQuery<{ scope_ref: string }>("select scope_ref from memory_records where scope_ref like 'speed:stop:%'");
const markers = () => adminQuery<{ n: string }>("select count(*)::text n from webhook_events where provider = 'wos_sms_stop_pending'");
const breakStopWrites = () => adminQuery(`create or replace function t_fail_stop() returns trigger language plpgsql as $$ begin if new.scope_ref like 'speed:stop:%' then raise exception 'injected stop failure'; end if; return new; end $$; drop trigger if exists t_fail_stop on memory_records; create trigger t_fail_stop before insert on memory_records for each row execute function t_fail_stop();`);
const fixStopWrites = () => adminQuery("drop trigger if exists t_fail_stop on memory_records");

beforeEach(async () => {
  await resetDb(); await fixStopWrites().catch(() => undefined);
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2027-06-01T16:00:00.000Z"));
  sent = []; setSmsPortForTests(livePort); process.env.TWILIO_AUTH_TOKEN = AUTH;
  await seedUser("owner", "owner@example.test");
  orgId = (await createOrg({ actorUserId: "owner", name: "Northside Nails" })).orgId;
  await quickstartBusiness({ actorUserId: "owner", orgId, name: "Northside Nails", industry: "nail_salon", timezone: "America/Chicago" });
  await approveAllTemplates({ actorUserId: "owner", orgId });
  await attestSmsRegistration({ actorUserId: "owner", orgId, phone: LINE, status: "approved" });
  token = (await enableFrontDesk({ actorUserId: "owner", orgId, displayName: "Northside Nails", timezone: "America/Chicago" })).publicToken;
});
afterEach(async () => { await fixStopWrites().catch(() => undefined); vi.useRealTimers(); setSmsPortForTests(undefined); if (ORIGINAL_AUTH === undefined) delete process.env.TWILIO_AUTH_TOKEN; else process.env.TWILIO_AUTH_TOKEN = ORIGINAL_AUTH; });
afterAll(async () => { await closePool(); });
const trySend = () => withTenant(orgId, (t) => sendSmsGuarded(t, orgId, LINE, { to: PHONE, body: "Hello", idempotencyKey: `k${Math.random()}`, purpose: "customer_requested" }));

describe("inbound STOP durability", () => {
  it("records STOP, acknowledges 200, and repeated STOP is idempotent", async () => {
    expect((await smsPost(req(stopMsg("SM1")), ctx())).status).toBe(200);
    expect((await smsPost(req(stopMsg("SM2", "stop")), ctx())).status).toBe(200);
    expect(await stopRows()).toHaveLength(1);
    await expect(trySend()).rejects.toThrow();
    expect(sent).toHaveLength(0);
  });

  it("FAILED durable write: returns 503 (not 200), records nothing, leaves a pending marker that still blocks sends", async () => {
    await breakStopWrites();
    const res = await smsPost(req(stopMsg("SM3")), ctx());
    expect(res.status).toBe(503);
    expect(await stopRows()).toHaveLength(0);          // rolled back, nothing half-written
    expect((await markers())[0]!.n).toBe("1");
    await expect(trySend()).rejects.toThrow();         // fails closed even though the tenant STOP row is missing
    expect(sent).toHaveLength(0);
  });

  it("simulated provider retry after the fault clears: 200, STOP durable, marker cleared, still suppressed", async () => {
    await breakStopWrites();
    expect((await smsPost(req(stopMsg("SM4")), ctx())).status).toBe(503);
    await fixStopWrites();
    expect((await smsPost(req(stopMsg("SM4")), ctx())).status).toBe(200); // same MessageSid redelivered
    expect(await stopRows()).toHaveLength(1);
    expect((await markers())[0]!.n).toBe("0");
    await expect(trySend()).rejects.toThrow();
  });

  it("NO retry arrives (Twilio default for a 5xx): the marker alone keeps the number blocked", async () => {
    await breakStopWrites();
    await smsPost(req(stopMsg("SM5")), ctx());
    await fixStopWrites();                              // database recovers, but Twilio never redelivers
    await expect(trySend()).rejects.toThrow();
    expect(sent).toHaveLength(0);
  });

  it("a forged request (bad signature) is rejected 403 and suppresses nothing", async () => {
    expect((await smsPost(req(stopMsg("SM6"), true), ctx())).status).toBe(403);
    expect(await stopRows()).toHaveLength(0);
  });

  it("non-STOP inbound processing is preserved (200 and a lead is filed)", async () => {
    const res = await smsPost(req({ MessageSid: "SM7", From: PHONE, To: LINE, Body: "Do you have time Friday?" }), ctx());
    expect(res.status).toBe(200);
    expect(await withTenant(orgId, (t) => findLeadByExternalKey(t, "twilio:sms:SM7"))).not.toBeNull();
  });

  it("STOP cancels a queued (awaiting-approval) text to that number, atomically with the STOP", async () => {
    const lead = await ingestLead({ actorUserId: "owner", orgId, source: "sms", externalKey: "q1", name: "Sam", phone: PHONE, purpose: "first_response", inboundInitiated: true, smsFrom: LINE, customBody: "Custom reply", businessName: "Northside Nails", now: new Date("2027-06-01T16:00:00.000Z") });
    expect(lead.outcome).toBe("queued");
    await smsPost(req(stopMsg("SM8")), ctx());
    const after = await withTenant(orgId, (t) => findLeadByExternalKey(t, "q1"));
    expect(after?.outcome).toBe("blocked");
    expect(after?.blockReason).toBe("stop");
  });

  it("a STOP keyword arriving through lead ingest also cancels queued texts to that number", async () => {
    const base = { actorUserId: "owner", orgId, source: "sms" as const, name: "Sam", phone: PHONE, purpose: "first_response" as const, inboundInitiated: true, smsFrom: LINE, businessName: "Northside Nails", now: new Date("2027-06-01T16:00:00.000Z") };
    expect((await ingestLead({ ...base, externalKey: "qi1", customBody: "Custom reply" })).outcome).toBe("queued");
    await ingestLead({ ...base, externalKey: "qi2", customBody: "STOP" });
    expect((await withTenant(orgId, (t) => findLeadByExternalKey(t, "qi1")))?.outcome).toBe("blocked");
  });

  it("an UNCERTAIN provider outcome keeps the send claim (no automatic re-send); a definitive refusal releases it", async () => {
    const claims = () => adminQuery<{ n: string }>("select count(*)::text n from webhook_events where provider = 'wos_sms'");
    const lead = { actorUserId: "owner", orgId, source: "sms" as const, name: "Sam", phone: PHONE, purpose: "first_response" as const, inboundInitiated: true, smsFrom: LINE, businessName: "Northside Nails", now: new Date("2027-06-01T16:00:00.000Z") };
    setSmsPortForTests({ mock: false, async send() { throw new Error("fetch timeout"); } });
    const r = await ingestLead({ ...lead, externalKey: "u1" });
    expect(r.blockReason).toBe("delivery_uncertain");
    expect((await claims())[0]!.n).toBe("1");
    setSmsPortForTests({ mock: false, async send() { throw new Error("twilio_send_failed:400:21211"); } });
    const r2 = await ingestLead({ ...lead, externalKey: "u2", phone: "+13125550177" });
    expect(r2.blockReason).toBe("provider_refused");
    expect((await claims())[0]!.n).toBe("1");           // the refused claim was released; only the uncertain one remains
  });

  it("failed STOP write also rolls back the queue cancellation (no partial state)", async () => {
    await ingestLead({ actorUserId: "owner", orgId, source: "sms", externalKey: "q2", name: "Sam", phone: PHONE, purpose: "first_response", inboundInitiated: true, smsFrom: LINE, customBody: "Custom reply", businessName: "Northside Nails", now: new Date("2027-06-01T16:00:00.000Z") });
    await breakStopWrites();
    await smsPost(req(stopMsg("SM9")), ctx());
    expect((await withTenant(orgId, (t) => findLeadByExternalKey(t, "q2")))?.outcome).toBe("queued");
  });
});
