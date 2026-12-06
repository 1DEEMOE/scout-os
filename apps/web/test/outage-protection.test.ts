import { execSync } from "node:child_process";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closePool, withTenant } from "@wos/db";
import {
  approveAllTemplates, attestSmsRegistration, createOrg, enableFrontDesk, expectedTwilioSignature, findLeadByExternalKey,
  ingestLead, quickstartBusiness, releaseDispatchHold, sendSmsGuarded, setSmsPortForTests, type SmsPort,
} from "@wos/core";
import { __forgetLocalHoldsForTests, engageDispatchHold } from "../../../packages/core/src/compliance/dispatch-hold";
import { markPendingStop } from "../../../packages/core/src/compliance/suppression-gate";
import { adminQuery, resetDb, seedUser } from "../../../packages/db/test/helpers";
import { POST as smsPost } from "../src/app/api/front-desk/[token]/sms/route";
import { TestClock } from "../../../packages/core/test/support/test-clock";

/**
 * Database-outage protection for opt-outs. Real PostgreSQL, real route handler, injected faults (triggers; and a real server stop for
 * the total-outage case). "Another application instance" is simulated by forgetting the process-local latch: the database hold row
 * is then the only thing protecting dispatch.
 */
const AUTH = "test_auth_token_123", BASE = "https://app.example.com", PHONE = "+13125550100", OTHER = "+13125550177", LINE = "+15559876543";
let orgId: string, token: string, sent: { to: string }[];
const livePort: SmsPort = { mock: false, async send(m) { sent.push(m); return { sid: `SM_${sent.length}`, mock: false }; } };
const ORIGINAL_AUTH = process.env.TWILIO_AUTH_TOKEN;
function req(params: Record<string, string>): Request {
  const url = `${BASE}/api/front-desk/${token}/sms`;
  return new Request(url, { method: "POST", body: new URLSearchParams(params).toString(), headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": expectedTwilioSignature(AUTH, url, params) } });
}
const ctx = () => ({ params: Promise.resolve({ token }) });
const stop = (sid: string) => ({ MessageSid: sid, From: PHONE, To: LINE, Body: "STOP" });
const stopRows = () => adminQuery<{ scope_ref: string }>("select scope_ref from memory_records where scope_ref like 'speed:stop:%'");
const holdRows = () => adminQuery<{ n: string }>("select count(*)::text n from webhook_events where provider = 'wos_dispatch_hold'");
const trySend = (to = OTHER) => withTenant(orgId, (t) => sendSmsGuarded(t, orgId, LINE, { to, body: "Hello", idempotencyKey: `k${Math.random()}`, purpose: "customer_requested" }));
const breakPrimary = () => adminQuery(`create or replace function t_fail_stop() returns trigger language plpgsql as $$ begin if new.scope_ref like 'speed:stop:%' then raise exception 'injected stop failure'; end if; return new; end $$; drop trigger if exists t_fail_stop on memory_records; create trigger t_fail_stop before insert on memory_records for each row execute function t_fail_stop();`);
const breakMarker = () => adminQuery(`create or replace function t_fail_marker() returns trigger language plpgsql as $$ begin if new.provider = 'wos_sms_stop_pending' then raise exception 'injected marker failure'; end if; return new; end $$; drop trigger if exists t_fail_marker on webhook_events; create trigger t_fail_marker before insert on webhook_events for each row execute function t_fail_marker();`);
const breakAtCommit = () => adminQuery(`create or replace function t_fail_commit() returns trigger language plpgsql as $$ begin if new.scope_ref like 'speed:stop:%' then raise exception 'injected commit-time failure'; end if; return null; end $$; drop trigger if exists t_fail_commit on memory_records; create constraint trigger t_fail_commit after insert on memory_records deferrable initially deferred for each row execute function t_fail_commit();`);
const heal = () => adminQuery("drop trigger if exists t_fail_stop on memory_records; drop trigger if exists t_fail_marker on webhook_events; drop trigger if exists t_fail_commit on memory_records");
const ATTEST = { reconciledBy: "ops@example.test", providerLogReviewedThrough: new Date("2026-12-05T17:00:00Z"), note: "provider log compared with stop records" };

beforeEach(async () => {
  __forgetLocalHoldsForTests();
  await resetDb(); await heal().catch(() => undefined);
  new TestClock().install();
  sent = []; setSmsPortForTests(livePort); process.env.TWILIO_AUTH_TOKEN = AUTH;
  await seedUser("owner", "owner@example.test");
  orgId = (await createOrg({ actorUserId: "owner", name: "Northside Nails" })).orgId;
  await quickstartBusiness({ actorUserId: "owner", orgId, name: "Northside Nails", industry: "nail_salon", timezone: "America/Chicago" });
  await approveAllTemplates({ actorUserId: "owner", orgId });
  await attestSmsRegistration({ actorUserId: "owner", orgId, phone: LINE, status: "approved" });
  token = (await enableFrontDesk({ actorUserId: "owner", orgId, displayName: "Northside Nails", timezone: "America/Chicago" })).publicToken;
});
afterEach(async () => { await heal().catch(() => undefined); __forgetLocalHoldsForTests(); vi.useRealTimers(); setSmsPortForTests(undefined); if (ORIGINAL_AUTH === undefined) delete process.env.TWILIO_AUTH_TOKEN; else process.env.TWILIO_AUTH_TOKEN = ORIGINAL_AUTH; });
afterAll(async () => { await closePool(); });

describe("outage scenarios", () => {
  it("1+2. primary fails, write-ahead marker holds: 503, number blocked, the rest of the tenant keeps working", async () => {
    await breakPrimary();
    expect((await smsPost(req(stop("SM1")), ctx())).status).toBe(503);
    await expect(trySend(PHONE)).rejects.toThrow();
    await trySend(OTHER);                                   // legitimate traffic to other numbers is preserved
    expect(sent.map((s) => s.to)).toEqual([OTHER]);
    expect((await holdRows())[0]!.n).toBe("0");             // marker is enough: no tenant-wide hold
  });

  it("3+5+8+12. BOTH writes fail: tenant-wide hold; database recovery alone does not release it; another instance is still blocked; only an attestation releases", async () => {
    await breakPrimary(); await breakMarker();
    expect((await smsPost(req(stop("SM2")), ctx())).status).toBe(503);
    await heal();                                           // database fully healthy again
    await expect(trySend(OTHER)).rejects.toThrow();         // process-local latch, even for a different number
    expect((await holdRows())[0]!.n).toBe("1");             // persisted once the database was reachable
    __forgetLocalHoldsForTests();                           // "another instance": no latch
    await expect(trySend(OTHER)).rejects.toThrow();         // the database hold row alone blocks it
    expect(sent).toHaveLength(0);
    await expect(releaseDispatchHold(orgId, { ...ATTEST, note: "ok" })).rejects.toThrow(/attestation/);
    await expect(trySend(OTHER)).rejects.toThrow();         // an invalid attestation changes nothing
    await smsPost(req(stop("SM2")), ctx());                 // provider redelivery (9): STOP is now durable
    expect(await stopRows()).toHaveLength(1);
    await expect(trySend(OTHER)).rejects.toThrow();         // ...but a redelivered STOP does not by itself prove the others were recovered
    await releaseDispatchHold(orgId, ATTEST);
    await trySend(OTHER);
    await expect(trySend(PHONE)).rejects.toThrow();         // the STOPped number stays suppressed
    expect(sent.map((s) => s.to)).toEqual([OTHER]);
  });

  it("4. PostgreSQL completely unavailable: an unattributable STOP is never acknowledged and holds all dispatch after recovery", async () => {
    // Defaults target the local PG16 service; a PG17 (or other) disposable server is driven with
    // TEST_PG_STOP_CMD / TEST_PG_START_CMD / TEST_PG_PORT. The test still simulates a total outage.
    const stopCmd = process.env.TEST_PG_STOP_CMD ?? "service postgresql stop";
    const startCmd = process.env.TEST_PG_START_CMD ?? "service postgresql start";
    const port = process.env.TEST_PG_PORT ?? "5432";
    const up = () => { for (let i = 0; i < 40; i++) { try { execSync(`pg_isready -q -h 127.0.0.1 -p ${port}`); return; } catch { execSync("sleep 0.5"); } } };
    execSync(stopCmd);
    let status: number;
    try { status = (await smsPost(req(stop("SM3")), ctx())).status; } finally { execSync(startCmd); up(); }
    expect(status).toBe(503);
    await expect(trySend(OTHER)).rejects.toThrow();          // global latch survives the database coming back
    await releaseDispatchHold("*", ATTEST);
    await trySend(OTHER);
    expect(sent).toHaveLength(1);
  }, 90_000);

  it("6. a queued/approved message that attempts dispatch during recovery is blocked, not sent", async () => {
    await breakPrimary(); await breakMarker();
    await smsPost(req(stop("SM4")), ctx());
    await heal();
    const lead = await ingestLead({ actorUserId: "owner", orgId, source: "sms", externalKey: "qq1", name: "Sam", phone: OTHER, purpose: "first_response", inboundInitiated: true, smsFrom: LINE, businessName: "Northside Nails", now: new Date() });
    expect(lead.outcome).toBe("blocked");
    expect(sent).toHaveLength(0);
    expect((await withTenant(orgId, (t) => findLeadByExternalKey(t, "qq1")))?.outcome).toBe("blocked");
  });

  it("7. process death during STOP (write-ahead marker durable, nothing else ran): a fresh instance still blocks the number", async () => {
    await markPendingStop(orgId, PHONE);
    __forgetLocalHoldsForTests();
    await expect(trySend(PHONE)).rejects.toThrow();
    await trySend(OTHER);
  });

  it("10. duplicate STOP requests arriving concurrently: all acknowledged, exactly one durable record, marker cleared", async () => {
    const r = await Promise.all(Array.from({ length: 6 }, (_, i) => smsPost(req(stop(`SMC${i}`)), ctx())));
    expect(r.map((x) => x.status)).toEqual([200, 200, 200, 200, 200, 200]);
    expect(await stopRows()).toHaveLength(1);
    expect((await adminQuery<{ n: string }>("select count(*)::text n from webhook_events where provider = 'wos_sms_stop_pending'"))[0]!.n).toBe("0");
  });

  it("11. failure at COMMIT: nothing is acknowledged, no half-state, the number stays blocked by the marker", async () => {
    await breakAtCommit();
    expect((await smsPost(req(stop("SM5")), ctx())).status).toBe(503);
    expect(await stopRows()).toHaveLength(0);
    await expect(trySend(PHONE)).rejects.toThrow();
    await heal();
    expect((await smsPost(req(stop("SM5")), ctx())).status).toBe(200);   // redelivery succeeds
    expect(await stopRows()).toHaveLength(1);
  });

  it("an engaged latch with an unreachable hold row still blocks (no I/O needed)", async () => {
    engageDispatchHold(orgId, "manual");
    await expect(trySend(OTHER)).rejects.toThrow();
  });
});
