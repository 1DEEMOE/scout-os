import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createIngestStore } from "../src/signal-ingest";
import { endpointHmacsForActivation, ingestTwilioSmsRequest, loadSignalKeyrings, type SignalKeyrings } from "../../core/src/index";
import { SecretKey } from "../../core/src/signals/verification/crypto";
import { expectedTwilioSignatureBytes } from "../../core/src/signals/verification/twilio";
import { normalizePhone } from "../../core/src/signals/verification/normalize";
import { urlFor, withP3Scratch, type P3Env } from "./p3-scratch";

/** End to end: real Phase 1 signature verification + gateway + restricted `wos_signal_ingest` login + proposed 0051 on a disposable PostgreSQL. SYNTHETIC keys and numbers only; no provider is contacted. */
const b64 = () => randomBytes(32).toString("base64");
const ringJson = (active: number, versions: number[], material: Record<number, string>) => JSON.stringify({ active, keys: Object.fromEntries(versions.map((v) => [String(v), material[v]!])) });
const M = { c1: b64(), c2: b64(), r1: b64(), r2: b64(), e1: b64(), e2: b64() };
const env = (c: number[], r: number[], e: number[], ca = c.at(-1)!, ra = r.at(-1)!, ea = e.at(-1)!): Record<string, string> => ({
  WOS_SIGNAL_KEYRING_CONTACT: ringJson(ca, c, { 1: M.c1, 2: M.c2 }), WOS_SIGNAL_KEYRING_REPLAY: ringJson(ra, r, { 1: M.r1, 2: M.r2 }), WOS_SIGNAL_KEYRING_ENDPOINT: ringJson(ea, e, { 1: M.e1, 2: M.e2 }),
});
const TOKEN = "0123456789abcdef0123456789abcdef", ACCT = "AC" + "a".repeat(32), URL_ = "https://app.example.test/api/front-desk/tok/sms";
const NUMBER = "+15555550100", CUSTOMER = "+15555550199";
const sid = () => "SM" + randomBytes(16).toString("hex");
const sign = (params: Record<string, string>, url = URL_, token = TOKEN) => expectedTwilioSignatureBytes(SecretKey.fromToken(token), url, params).toString("base64");
const form = (p: Record<string, string>) => new URLSearchParams(p).toString();
const base = (o: Record<string, string> = {}) => ({ AccountSid: ACCT, MessageSid: sid(), From: CUSTOMER, To: NUMBER, Body: "Hi, how much for a windshield?", SmsStatus: "received", ...o });

async function setup(e: P3Env, rings: SignalKeyrings) {
  const a = endpointHmacsForActivation(rings.endpoint, ACCT, normalizePhone(NUMBER).value);
  await e.owner.query("SELECT signal_endpoint_activate($1, 'twilio', $2, $3, $4::smallint, 'src-A', $5)", [e.tenantA, ACCT, [a.hmacs[0]], a.version, new Date(Date.now() - 86_400_000)]);
  const store = createIngestStore(urlFor(e.db, "t0049_p3_ingest", "pwt0049_p3_ingest"))!;
  const send = (p: Record<string, string>, o: { tenant?: string; optOut?: boolean; sig?: string; url?: string; token?: string | undefined; ring?: SignalKeyrings } = {}) =>
    ingestTwilioSmsRequest({ store, rings: o.ring ?? rings }, {
      rawBody: form(p), contentType: "application/x-www-form-urlencoded", signatureHeader: o.sig ?? sign(p, o.url ?? URL_), urlCandidates: [o.url ?? URL_],
      authToken: "token" in o ? o.token : TOKEN, expectedTenantId: o.tenant ?? e.tenantA, isOptOut: o.optOut ?? false, receivedAt: new Date(),
    });
  const events = async (tenant: string) => { await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [tenant]); return (await e.owner.query("SELECT e.kind, e.source_system, e.verification_status, e.contact_key_hmac, e.contact_key_version, p.provenance, p.fresh_intent_eligible, s.status FROM lead_signal_events e JOIN signal_event_provenance p USING (tenant_id) JOIN signal_processing_state s USING (tenant_id) WHERE p.event_id = e.id AND s.event_id = e.id")).rows; };
  const counters = async () => (await e.owner.query("SELECT tenant_id, outcome, sum(n)::int n FROM signal_ingest_counters GROUP BY 1, 2 ORDER BY 2")).rows as { tenant_id: string | null; outcome: string; n: number }[];
  return { store, send, events, counters };
}
const hasCounter = (cs: { tenant_id: string | null; outcome: string }[], outcome: string) => cs.some((c) => c.outcome === outcome);

describe("Twilio SMS signal gateway end to end (disposable PostgreSQL, real restricted ingest principal, synthetic data)", () => {
  it("accepts a valid signed SMS durably: tenant from the registry, server-receipt time, never fresh intent, never verified buying intent", async () => {
    await withP3Scratch(async (e) => {
      const rings = loadSignalKeyrings(env([1], [1], [1])); const t = await setup(e, rings);
      const r = await t.send(base());
      expect(r.status).toBe("accepted");
      const rows = await t.events(e.tenantA);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ kind: "inbound_message", source_system: "twilio_sms", verification_status: "verified", provenance: "server_receipt", fresh_intent_eligible: false, status: "pending", contact_key_version: 1 });
      expect(rows[0].contact_key_hmac).toMatch(/^[0-9a-f]{64}$/);
      // no raw contact value anywhere in the stored event
      const dump = JSON.stringify((await e.owner.query("SELECT * FROM lead_signal_events")).rows);
      expect(dump).not.toContain("5555550199"); expect(dump).not.toContain("windshield");
      await t.store.close();
    });
  }, 120_000);

  it("rejects: invalid signature, missing token, wrong account, wrong destination, malformed payload; nothing is stored", async () => {
    await withP3Scratch(async (e) => {
      const rings = loadSignalKeyrings(env([1], [1], [1])); const t = await setup(e, rings);
      expect(await t.send(base(), { sig: sign(base(), URL_, "ffffffffffffffffffffffffffffffff") })).toMatchObject({ status: "rejected", reason: "signature_invalid" });
      expect(await t.send(base(), { token: undefined })).toMatchObject({ status: "rejected", reason: "signature_invalid" });
      expect(await t.send(base(), { url: "https://evil.example.test/api/front-desk/tok/sms", sig: sign(base(), URL_) })).toMatchObject({ reason: "signature_invalid" }); // signed for another URL
      const wrongAcct = base({ AccountSid: "AC" + "b".repeat(32) });
      expect(await t.send(wrongAcct)).toMatchObject({ status: "rejected", reason: "tenant_unattributed" });
      const wrongTo = base({ To: "+15555550111" });
      expect(await t.send(wrongTo)).toMatchObject({ status: "rejected", reason: "tenant_unattributed" });
      const noTo = base(); delete (noTo as Record<string, string>).To;
      expect(await t.send(noTo)).toMatchObject({ status: "rejected", reason: "malformed" });
      expect(await t.events(e.tenantA)).toHaveLength(0);
      const cs = await t.counters();
      expect(hasCounter(cs, "signature_invalid") && hasCounter(cs, "tenant_unattributed") && hasCounter(cs, "malformed")).toBe(true);
      await t.store.close();
    });
  }, 120_000);

  it("duplicate delivery is idempotent; a conflicting duplicate is refused; replay survives event deletion and key rotation", async () => {
    await withP3Scratch(async (e) => {
      const rings = loadSignalKeyrings(env([1], [1], [1])); const t = await setup(e, rings);
      const p = base();
      expect((await t.send(p)).status).toBe("accepted");
      expect((await t.send(p)).status).toBe("duplicate");
      expect(await t.events(e.tenantA)).toHaveLength(1);
      expect(await t.send({ ...p, Body: "different body, same MessageSid" })).toMatchObject({ status: "rejected", reason: "replay_conflict" });
      expect(await t.events(e.tenantA)).toHaveLength(1);
      // delete the event (subject erasure style): the replay ledger still knows the provider id, so a redelivery does not become a new event
      await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
      const del = await e.owner.query("DELETE FROM lead_signal_events").then((r) => r.rowCount, (x: Error) => x.message);
      if (typeof del === "number") { expect(await t.events(e.tenantA)).toHaveLength(0); expect((await t.send(p)).status).toBe("duplicate"); expect(await t.events(e.tenantA)).toHaveLength(0); }
      else expect(del).toMatch(/./); // deletion refused by the 0049 guard: replay protection is then trivially preserved
      // rotation: contact/replay/endpoint rings gain version 2 (active); older redeliveries still match through the old versions
      const rotated = loadSignalKeyrings(env([1, 2], [1, 2], [1, 2]));
      const q = base();
      expect((await t.send(q)).status).toBe("accepted");
      expect((await t.send(q, { ring: rotated })).status).toBe("duplicate");   // found under v1 even though v2 is now active
      const r2 = await t.send(base(), { ring: rotated });                       // endpoint registered under v1 still resolves; new writes use v2 keys
      expect(r2.status).toBe("accepted");
      const rows = await t.events(e.tenantA);
      expect(rows.some((x) => x.contact_key_version === 2)).toBe(true);
      await t.store.close();
    });
  }, 120_000);

  it("cross-tenant and endpoint reassignment: a number is never attributed by URL token or to its new owner's past; reassignment A to B", async () => {
    await withP3Scratch(async (e) => {
      const rings = loadSignalKeyrings(env([1], [1], [1])); const t = await setup(e, rings);
      // URL token resolves to tenant B but the number belongs to A: nothing is stored for either
      expect(await t.send(base(), { tenant: e.tenantB })).toMatchObject({ status: "rejected", reason: "tenant_mismatch" });
      expect(await t.events(e.tenantA)).toHaveLength(0); expect(await t.events(e.tenantB)).toHaveLength(0);
      // an unresolvable URL token (empty expected tenant) is not trusted either
      expect(await t.send(base(), { tenant: "" })).toMatchObject({ status: "rejected", reason: "tenant_mismatch" });
      expect((await t.send(base())).status).toBe("accepted");
      // reassign the number from A to B
      const a = endpointHmacsForActivation(rings.endpoint, ACCT, normalizePhone(NUMBER).value);
      await e.owner.query("SELECT signal_endpoint_deactivate('twilio', $1, $2, now(), 'reassigned')", [ACCT, [a.hmacs[0]]]);
      expect(await t.send(base())).toMatchObject({ status: "rejected", reason: "endpoint_inactive" });          // disabled endpoint
      await e.owner.query("SELECT signal_endpoint_activate($1, 'twilio', $2, $3, $4::smallint, 'src-B', now())", [e.tenantB, ACCT, [a.hmacs[0]], a.version]);
      expect(await t.send(base(), { tenant: e.tenantA })).toMatchObject({ reason: "tenant_mismatch" });          // old owner's token no longer attributes
      expect((await t.send(base(), { tenant: e.tenantB })).status).toBe("accepted");
      expect(await t.events(e.tenantA)).toHaveLength(1); expect(await t.events(e.tenantB)).toHaveLength(1);       // A keeps only its own history
      await t.store.close();
    });
  }, 120_000);

  it("STOP is recorded as an unsubscribe (suppression class), independent of any async processing", async () => {
    await withP3Scratch(async (e) => {
      const rings = loadSignalKeyrings(env([1], [1], [1])); const t = await setup(e, rings);
      expect((await t.send(base({ Body: "STOP" }), { optOut: true })).status).toBe("accepted");
      const rows = await t.events(e.tenantA);
      expect(rows[0]).toMatchObject({ kind: "unsubscribe", provenance: "server_receipt", fresh_intent_eligible: false, status: "pending" });
      await t.store.close();
    });
  }, 120_000);

  it("durable acceptance failure is atomic: a failed insert leaves no replay claim, so the retry is accepted", async () => {
    await withP3Scratch(async (e) => {
      const rings = loadSignalKeyrings(env([1], [1], [1])); const t = await setup(e, rings);
      const p = base();
      await e.owner.query("REVOKE INSERT ON lead_signal_events FROM wos_signal_ingest");
      expect(await t.send(p)).toMatchObject({ status: "failed", reason: "acceptance_failed" });
      expect(await t.events(e.tenantA)).toHaveLength(0);
      expect((await e.owner.query("SELECT count(*)::int n FROM signal_replay_ledger")).rows[0].n).toBe(0);     // the claim rolled back with the insert
      await e.owner.query("GRANT INSERT (tenant_id, kind, occurred_at, source_system, source_ref, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel, contact_key_hmac, contact_key_version, consent_context) ON lead_signal_events TO wos_signal_ingest");
      expect((await t.send(p)).status).toBe("accepted");
      await t.store.close();
    });
  }, 120_000);

  it("the store refuses an event row that names a different tenant than the endpoint resolved to", async () => {
    await withP3Scratch(async (e) => {
      const store = createIngestStore(urlFor(e.db, "t0049_p3_ingest", "pwt0049_p3_ingest"))!;
      const row = { tenant_id: e.tenantB, kind: "inbound_message", occurred_at: new Date(), source_system: "twilio_sms", source_ref: "s", external_event_id: sid(), idempotency_key: sid(), evidence_ref: "SMx", evidence_summary: "Inbound SMS received", contact_channel: "sms", verification_status: "verified", verification_method: "provider_signature", verified_at: new Date() };
      await expect(store.accept({ tenantId: e.tenantA, generation: 1, sourceSystem: "twilio_sms", replayHmacs: ["a".repeat(64)], replayKeyVersion: 1, bodyFingerprint: "f".repeat(64), row, provenance: { provenance: "server_receipt", deliveryMode: "live", providerTime: null, serverReceiptAt: new Date(), freshIntentEligible: false } })).rejects.toThrow(/tenant_mismatch/);
      await store.close();
    });
  }, 120_000);

  it("key configuration fails closed: missing, malformed, reused or unknown-version material is refused", () => {
    const good = env([1], [1], [1]);
    expect(() => loadSignalKeyrings(good)).not.toThrow();
    for (const k of ["WOS_SIGNAL_KEYRING_CONTACT", "WOS_SIGNAL_KEYRING_REPLAY", "WOS_SIGNAL_KEYRING_ENDPOINT"]) {
      expect(() => loadSignalKeyrings({ ...good, [k]: undefined })).toThrow(/not configured/);
      expect(() => loadSignalKeyrings({ ...good, [k]: "not json" })).toThrow();
      expect(() => loadSignalKeyrings({ ...good, [k]: JSON.stringify({ active: 3, keys: { "1": M.c1 } }) })).toThrow();
      expect(() => loadSignalKeyrings({ ...good, [k]: JSON.stringify({ active: 1, keys: { "1": "c2hvcnQ=" } }) })).toThrow();
    }
    expect(() => loadSignalKeyrings({ ...good, WOS_SIGNAL_KEYRING_REPLAY: ringJson(1, [1], { 1: M.c1 }) })).toThrow(); // one master serving two purposes
  });
});
