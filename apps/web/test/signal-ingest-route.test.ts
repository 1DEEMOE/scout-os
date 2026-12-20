import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closePool } from "@wos/db";
import { approveAllTemplates, attestSmsRegistration, createOrg, enableFrontDesk, expectedTwilioSignature, quickstartBusiness, setSmsPortForTests } from "@wos/core";
import { adminQuery, resetDb, seedUser } from "../../../packages/db/test/helpers";

// The ingest runtime is replaced so the ROUTE's ordering and acknowledgement rules are tested without a signal schema (the schema itself is proven in packages/db against PostgreSQL).
const runtime = vi.hoisted(() => ({ mode: "off" as "off" | "on" | "misconfigured", decision: { ack: true } as { ack: boolean; reason?: string }, calls: [] as { isOptOut: boolean; stopRowsAtCall: number }[], probe: (async () => 0) as () => Promise<number> }));
vi.mock("../src/server/signal-ingest", () => ({
  ingestRuntime: () => (runtime.mode === "off" ? { mode: "off" } : runtime.mode === "misconfigured" ? { mode: "misconfigured" } : { mode: "on", store: {}, rings: {} }),
  ingestInboundSms: async (rt: { mode: string }, i: { isOptOut: boolean }) => {
    if (rt.mode === "off") return { ack: true };
    if (rt.mode === "misconfigured") return { ack: false, reason: "signal_ingest_misconfigured" };
    runtime.calls.push({ isOptOut: i.isOptOut, stopRowsAtCall: await runtime.probe() });
    return runtime.decision;
  },
}));
import { POST as smsPost } from "../src/app/api/front-desk/[token]/sms/route";

const AUTH = "test_auth_token_123", BASE = "https://app.example.com", PHONE = "+13125550100", LINE = "+15559876543";
let orgId: string, token: string;
const ORIGINAL_AUTH = process.env.TWILIO_AUTH_TOKEN;
const stopRows = async () => (await adminQuery<{ n: string }>("select count(*)::text n from memory_records where scope_ref like 'speed:stop:%'"))[0]!.n;
function req(params: Record<string, string>): Request {
  const url = `${BASE}/api/front-desk/${token}/sms`;
  return new Request(url, { method: "POST", body: new URLSearchParams(params).toString(), headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": expectedTwilioSignature(AUTH, url, params) } });
}
const ctx = () => ({ params: Promise.resolve({ token }) });
const msg = (sid: string, body: string) => ({ MessageSid: sid, From: PHONE, To: LINE, Body: body });

beforeEach(async () => {
  await resetDb();
  runtime.mode = "off"; runtime.decision = { ack: true }; runtime.calls = []; runtime.probe = async () => Number(await stopRows());
  setSmsPortForTests({ mock: false, async send() { return { sid: "SM_x", mock: false }; } }); process.env.TWILIO_AUTH_TOKEN = AUTH;
  await seedUser("owner", "owner@example.test");
  orgId = (await createOrg({ actorUserId: "owner", name: "Northside Nails" })).orgId;
  await quickstartBusiness({ actorUserId: "owner", orgId, name: "Northside Nails", industry: "nail_salon", timezone: "America/Chicago" });
  await approveAllTemplates({ actorUserId: "owner", orgId });
  await attestSmsRegistration({ actorUserId: "owner", orgId, phone: LINE, status: "approved" });
  token = (await enableFrontDesk({ actorUserId: "owner", orgId, displayName: "Northside Nails", timezone: "America/Chicago" })).publicToken;
});
afterEach(() => { setSmsPortForTests(undefined); if (ORIGINAL_AUTH === undefined) delete process.env.TWILIO_AUTH_TOKEN; else process.env.TWILIO_AUTH_TOKEN = ORIGINAL_AUTH; });
afterAll(async () => { await closePool(); });

describe("inbound SMS route with durable signal acceptance", () => {
  it("flag off: existing behavior, ingestion never consulted", async () => {
    expect((await smsPost(req(msg("SM1", "STOP")), ctx())).status).toBe(200);
    expect(await stopRows()).toBe("1"); expect(runtime.calls).toHaveLength(0);
  });
  it("flag on: the STOP is durably recorded BEFORE ingestion runs, and the request is acknowledged only after acceptance", async () => {
    runtime.mode = "on";
    expect((await smsPost(req(msg("SM2", "STOP")), ctx())).status).toBe(200);
    expect(runtime.calls).toEqual([{ isOptOut: true, stopRowsAtCall: 1 }]);
  });
  it("durable acceptance failure: 503, but a STOP in the same request is already recorded (independent of async processing)", async () => {
    runtime.mode = "on"; runtime.decision = { ack: false, reason: "acceptance_failed" };
    const res = await smsPost(req(msg("SM3", "STOP")), ctx());
    expect(res.status).toBe(503);
    expect(await stopRows()).toBe("1");
  });
  it("a generic inbound message is ingested as NOT an opt-out and acknowledged on acceptance", async () => {
    runtime.mode = "on";
    expect((await smsPost(req(msg("SM4", "How much for a manicure?")), ctx())).status).toBe(200);
    expect(runtime.calls).toEqual([{ isOptOut: false, stopRowsAtCall: 0 }]);
  });
  it("misconfigured ingestion fails closed with 503 after the existing processing ran", async () => {
    runtime.mode = "misconfigured";
    const res = await smsPost(req(msg("SM5", "STOP")), ctx());
    expect(res.status).toBe(503); expect(await stopRows()).toBe("1");
  });
  it("an unsigned request is rejected before anything runs", async () => {
    runtime.mode = "on";
    const url = `${BASE}/api/front-desk/${token}/sms`;
    const bad = new Request(url, { method: "POST", body: new URLSearchParams(msg("SM6", "STOP")).toString(), headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": "AAAAbbbbCCCCddddEEEEffffGGG=" } });
    expect((await smsPost(bad, ctx())).status).toBe(403);
    expect(await stopRows()).toBe("0"); expect(runtime.calls).toHaveLength(0);
  });
});
