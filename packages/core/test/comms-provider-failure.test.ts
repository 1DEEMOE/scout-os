import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { closePool, withTenant, type Tx } from "@wos/db";
import { attestSmsRegistration, createOrg, recordSmsConsent, resetMockSms, resetSmsPorts, sendSmsGuarded, setSmsPortForTests, type SmsPort } from "../src/index";
import { classifyProviderFailure } from "../src/compliance/provider-failure";
import { DispatchFailed, DispatchUncertain, DuplicateDispatch } from "../src/compliance/dispatch-state";
import { SuppressedRecipient } from "../src/compliance/suppression-gate";
import { systemRecordSmsStop } from "../src/speed/service";
import { resetDb, seedUser } from "../../db/test/helpers";

const LINE = "+15559876543", PHONE = "+13125550100";
const E = (m: string, name = "Error") => Object.assign(new Error(m), { name });

describe("provider failure classification (the documented matrix)", () => {
  // [error, kind, acceptance, retrySafe, retryUseful, operator, reconcile]
  const rows: [Error, string, "no" | "unknown", boolean, boolean, boolean, boolean][] = [
    [E("twilio_send_failed:401"), "invalid_credentials", "no", true, false, true, false],
    [E("twilio_send_failed:401:20003"), "invalid_credentials", "no", true, false, true, false],
    [E("twilio_send_failed:403"), "account_suspended", "no", true, false, true, false],
    [E("twilio_send_failed:400:21211"), "invalid_recipient", "no", true, false, false, false],
    [E("twilio_send_failed:400:21614"), "invalid_recipient", "no", true, false, false, false],
    [E("twilio_send_failed:400:21610"), "provider_opt_out", "no", true, false, true, false],
    [E("twilio_send_failed:400:21602"), "invalid_request", "no", true, false, true, false],
    [E("twilio_send_failed:404"), "invalid_request", "no", true, false, true, false],
    [E("twilio_send_failed:429"), "rate_limited", "no", true, true, false, false],
    [E("twilio_send_failed:408"), "timeout", "unknown", false, false, false, true],
    [E("twilio_send_failed:500"), "provider_server_error", "unknown", false, false, false, true],
    [E("twilio_send_failed:503"), "provider_server_error", "unknown", false, false, false, true],
    [E("fetch timeout"), "timeout", "unknown", false, false, false, true],
    [E("aborted", "AbortError"), "timeout", "unknown", false, false, false, true],
    [E("connect ECONNREFUSED 10.0.0.1:443"), "connection_failure", "unknown", false, false, false, true],
    [E("socket hang up"), "connection_failure", "unknown", false, false, false, true],
    [E("Postmark send failed (HTTP 422, code 406)"), "invalid_recipient", "no", true, false, false, false],
    [E("Postmark send failed (HTTP 401, code ?)"), "invalid_credentials", "no", true, false, true, false],
    [E("Postmark send failed (HTTP 500, code ?)"), "provider_server_error", "unknown", false, false, false, true],
    [E("something nobody has seen before"), "unknown", "unknown", false, false, false, true],
  ];
  it.each(rows)("%s", (err, kind, acceptance, retrySafe, retryUseful, operator, reconcile) => {
    expect(classifyProviderFailure(err)).toEqual({ kind, acceptance, retrySafe, retryUseful, operator, reconcile, reauthorize: true });
  });
  it("non-Error throwables and look-alike strings are unknown (never a refusal)", () => {
    for (const v of [undefined, null, "twilio_send_failed:400", 42, { message: "twilio_send_failed:400" }]) expect(classifyProviderFailure(v).acceptance).toBe("unknown");
    expect(classifyProviderFailure(E("prefix twilio_send_failed:400 suffix")).acceptance).toBe("unknown");   // anchored: embedded text cannot forge a refusal
  });
  it("provider text never survives into the classification", () => {
    const c = classifyProviderFailure(E("twilio_send_failed:400:21211 to +13125550100 body 'hello' token=SKabc123"));
    expect(JSON.stringify(c)).not.toMatch(/3125550100|hello|SKabc/);
  });
});

describe("retries go back through the gateway", () => {
  let org: string, calls: number, behavior: () => Promise<void>;
  const port: SmsPort = { mock: false, async send() { calls++; await behavior(); return { sid: `SM${calls}`, mock: false }; } };
  const ownerTx = <T,>(fn: (t: Tx) => Promise<T>) => withTenant(org, fn);
  const send = (key: string) => ownerTx((t) => sendSmsGuarded(t, org, LINE, { to: PHONE, body: "Hi", idempotencyKey: key, purpose: "customer_requested" }));
  beforeEach(async () => {
    await resetDb(); resetMockSms(); resetSmsPorts(); calls = 0; behavior = async () => undefined; setSmsPortForTests(port);
    await seedUser("o", "o@example.test"); org = (await createOrg({ actorUserId: "o", name: "A" })).orgId;
    await attestSmsRegistration({ actorUserId: "o", orgId: org, phone: LINE, status: "approved" });
    await recordSmsConsent({ actorUserId: "o", orgId: org, phone: PHONE, evidence: "Signed the work order" });
  });
  afterEach(() => setSmsPortForTests(undefined));
  afterAll(async () => { await closePool(); });

  it("rate limit: refusal is definitive and a retry is allowed; a STOP between the attempts blocks the retry without calling the provider", async () => {
    behavior = async () => { throw new Error("twilio_send_failed:429"); };
    await expect(send("r1")).rejects.toMatchObject({ name: "DispatchFailed", classification: { kind: "rate_limited", retryUseful: true } });
    await ownerTx((t) => systemRecordSmsStop(t, org, PHONE));
    behavior = async () => undefined;
    await expect(send("r1")).rejects.toBeInstanceOf(SuppressedRecipient);   // suppression re-checked before the permitted retry
    expect(calls).toBe(1);
  });
  it("terminal refusals are recorded as stable kinds, not provider text", async () => {
    behavior = async () => { throw new Error("twilio_send_failed:403"); };
    const e = await send("r2").catch((x) => x);
    expect(e).toBeInstanceOf(DispatchFailed);
    expect(e.reason).toBe("account_suspended");
    expect(e.message).not.toMatch(/403/);
  });
  it("server errors and timeouts are UNCERTAIN: no blind retry, reason is a stable code", async () => {
    behavior = async () => { throw new Error("twilio_send_failed:503"); };
    const e = await send("r3").catch((x) => x);
    expect(e).toBeInstanceOf(DispatchUncertain);
    expect(e.reason).toBe("provider_server_error");
    behavior = async () => undefined;
    await expect(send("r3")).rejects.toBeInstanceOf(DuplicateDispatch);
    expect(calls).toBe(1);
  });
  it("an unclassifiable error whose text pretends to be a refusal is still uncertain", async () => {
    behavior = async () => { throw new Error("proxy said: twilio_send_failed:400:21211 but it was lying"); };
    await expect(send("r4")).rejects.toBeInstanceOf(DispatchUncertain);
  });
});
