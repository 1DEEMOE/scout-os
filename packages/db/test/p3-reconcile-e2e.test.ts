import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createReconcilerStore } from "../src/signal-ingest";
import { endpointHmacsForActivation, loadSignalKeyrings, reconcileInboundSms, releaseDispatchHoldVerified, resolveUncertainDeliveries, type InboundItem, type ProviderListingPort } from "../../core/src/index";
import { __forgetLocalHoldsForTests, dispatchHeld, engageDispatchHold, releaseDispatchHold } from "../../core/src/compliance/dispatch-hold";
import { normalizePhone } from "../../core/src/signals/verification/normalize";
import { urlFor, withP3Scratch, type P3Env } from "./p3-scratch";

/** STOP/dispatch reconciliation against PostgreSQL with the REAL restricted reconciler login, a MOCKED provider port and synthetic data. */
const b64 = () => randomBytes(32).toString("base64");
const rings = () => loadSignalKeyrings({ WOS_SIGNAL_KEYRING_CONTACT: JSON.stringify({ active: 1, keys: { "1": b64() } }), WOS_SIGNAL_KEYRING_REPLAY: JSON.stringify({ active: 1, keys: { "1": b64() } }), WOS_SIGNAL_KEYRING_ENDPOINT: JSON.stringify({ active: 1, keys: { "1": b64() } }) });
const ACCT = "AC" + "c".repeat(32), NUMBER = "+15555550100", CUST = "+15555550177";
const hr = 3_600_000;
function provider(items: InboundItem[], o: { complete?: boolean; pages?: number; fail?: boolean } = {}): ProviderListingPort {
  return {
    listInbound: async ({ cursor }) => {
      if (o.fail) throw new Error("provider down");
      const pages = o.pages ?? 1, p = cursor ? Number(cursor) : 0, per = Math.ceil(items.length / pages) || 1;
      return { items: items.slice(p * per, (p + 1) * per), nextCursor: p + 1 < pages ? String(p + 1) : null, complete: o.complete ?? true };
    },
    lookupOutbound: async (ref) => (ref === "d-ok" ? { state: "accepted", providerRef: "SM1" } : ref === "d-no" ? { state: "not_accepted", providerRef: null } : { state: "unknown", providerRef: null }),
  };
}
function suppression() {
  const stops = new Set<string>(); const recorded: string[] = [];
  return { stops, recorded, port: { hasStop: async (t: string, p: string) => stops.has(`${t}|${p}`), recordStop: async (t: string, p: string) => { stops.add(`${t}|${p}`); recorded.push(`${t}|${p}`); } } };
}
async function env(e: P3Env) {
  const r = rings(); const a = endpointHmacsForActivation(r.endpoint, ACCT, normalizePhone(NUMBER).value);
  await e.owner.query("SELECT signal_endpoint_activate($1, 'twilio', $2, $3, $4::smallint, 'src-A', $5)", [e.tenantA, ACCT, [a.hmacs[0]], a.version, new Date(Date.now() - 30 * 24 * hr)]);
  return { r, a, rec: createReconcilerStore(urlFor(e.db, "t0049_p3_recon", "pwt0049_p3_recon"))! };
}
const msg = (body: string, at: Date, from = CUST, to = NUMBER): InboundItem => ({ providerRef: "SM" + randomBytes(16).toString("hex"), from, to, body, sentAt: at });

describe("STOP reconciliation recovery barrier (disposable PostgreSQL, real reconciler principal, mocked provider)", () => {
  it("recovers a STOP lost in the outage, records coverage, and only then allows a hold release", async () => {
    await withP3Scratch(async (e) => {
      const { r, rec } = await env(e);
      const since = new Date(Date.now() - 3 * hr), until = new Date(Date.now() - hr), sp = suppression();
      __forgetLocalHoldsForTests(); engageDispatchHold(e.tenantA, "stop_unproven");
      expect(await dispatchHeld(e.tenantA)).not.toBeNull();
      // no run yet: verified release refuses, and so does the production-mode attested path
      expect(await releaseDispatchHoldVerified(rec, e.tenantA, { since, until })).toEqual({ released: false, reason: "reconciliation_not_covering_window" });
      process.env.WOS_REQUIRE_VERIFIED_HOLD_RELEASE = "on";
      await expect(releaseDispatchHold(e.tenantA, { reconciledBy: "a person", providerLogReviewedThrough: until, note: "I looked at the logs, trust me" })).rejects.toThrow(/verified_reconciliation/);
      expect(await dispatchHeld(e.tenantA)).not.toBeNull();
      const items = [msg("STOP", new Date(since.getTime() + 600_000)), msg("Hello there", new Date(since.getTime() + 900_000)), msg("stop", new Date(since.getTime() + 1_200_000), "+15555550178")];
      const out = await reconcileInboundSms({ reconciler: rec, provider: provider(items, { pages: 2 }), suppression: sp.port, endpointRing: r.endpoint }, { tenantId: e.tenantA, accountRef: ACCT, sourceRef: "src-A", since, until });
      expect(out).toMatchObject({ status: "recorded", complete: true, counts: { listed: 3, matched: 1, recovered: 2, uncertain: 0 } });
      expect(sp.recorded).toHaveLength(2);
      // the run must COMPLETE after the window: a run recorded now covers a window that ended an hour ago
      expect(await releaseDispatchHoldVerified(rec, e.tenantA, { since, until })).toEqual({ released: true });
      expect(await dispatchHeld(e.tenantA)).toBeNull();
      delete process.env.WOS_REQUIRE_VERIFIED_HOLD_RELEASE;
      await rec.close();
    });
  }, 120_000);

  it("an incomplete or failing provider listing grants no coverage; unattributable messages make the run incomplete", async () => {
    await withP3Scratch(async (e) => {
      const { r, rec } = await env(e);
      const since = new Date(Date.now() - 3 * hr), until = new Date(Date.now() - hr), sp = suppression();
      const deps = (p: ProviderListingPort) => ({ reconciler: rec, provider: p, suppression: sp.port, endpointRing: r.endpoint });
      const q = { tenantId: e.tenantA, accountRef: ACCT, sourceRef: "src-A", since, until };
      expect(await reconcileInboundSms(deps(provider([], { complete: false })), q)).toEqual({ status: "incomplete_listing" });
      expect(await reconcileInboundSms(deps(provider([], { fail: true })), q)).toEqual({ status: "failed" });
      expect(await rec.covers(e.tenantA, "twilio_sms", since, until)).toBe(false);
      // message to a number nobody owned (unattributable) => uncertain => incomplete run => no coverage
      const stray = msg("STOP", new Date(since.getTime() + 60_000), CUST, "+15555550222");
      expect(await reconcileInboundSms(deps(provider([stray])), q)).toMatchObject({ status: "recorded", complete: false, counts: { uncertain: 1 } });
      expect(await rec.covers(e.tenantA, "twilio_sms", since, until)).toBe(false);
      expect(sp.recorded).toHaveLength(0);                                     // nothing attributed to this tenant
      expect(await releaseDispatchHoldVerified(null, e.tenantA, { since, until })).toEqual({ released: false, reason: "reconciliation_store_unavailable" });
      expect(await releaseDispatchHoldVerified(rec, e.tenantA, { since: until, until: since })).toMatchObject({ released: false, reason: "invalid_window" });
      expect(await releaseDispatchHoldVerified(rec, e.tenantA, { since, until: new Date(Date.now() + hr) })).toMatchObject({ released: false, reason: "invalid_window" });
      await rec.close();
    });
  }, 120_000);

  it("global hold: released only when EVERY tenant with an endpoint in the window has a covering complete run", async () => {
    await withP3Scratch(async (e) => {
      const { r, a, rec } = await env(e);
      await e.owner.query("SELECT signal_endpoint_activate($1, 'twilio', $2, $3, $4::smallint, 'src-B', $5)", [e.tenantB, ACCT, [endpointHmacsForActivation(r.endpoint, ACCT, "+15555550999").hmacs[0]], a.version, new Date(Date.now() - 30 * 24 * hr)]);
      const since = new Date(Date.now() - 3 * hr), until = new Date(Date.now() - hr);
      __forgetLocalHoldsForTests(); engageDispatchHold("*", "stop_unattributed");
      expect(await releaseDispatchHoldVerified(rec, "*", { since, until })).toEqual({ released: false, reason: "reconciliation_not_covering_window" });
      const deps = { reconciler: rec, provider: provider([]), suppression: suppression().port, endpointRing: r.endpoint };
      await reconcileInboundSms(deps, { tenantId: e.tenantA, accountRef: ACCT, sourceRef: "src-A", since, until });
      expect(await releaseDispatchHoldVerified(rec, "*", { since, until })).toMatchObject({ released: false });   // tenant B still uncovered
      expect(await dispatchHeld(e.tenantA)).not.toBeNull();
      await reconcileInboundSms(deps, { tenantId: e.tenantB, accountRef: ACCT, sourceRef: "src-B", since, until });
      expect(await releaseDispatchHoldVerified(rec, "*", { since, until })).toEqual({ released: true });
      expect(await dispatchHeld(e.tenantA)).toBeNull();
      await rec.close();
    });
  }, 120_000);

  it("historical ownership: a STOP sent to a number before it was reassigned is never applied to its new tenant", async () => {
    await withP3Scratch(async (e) => {
      const { r, a, rec } = await env(e);
      const since = new Date(Date.now() - 10 * hr), until = new Date(Date.now() - hr), sp = suppression();
      // reassign the number A -> B at -5h
      await e.owner.query("SELECT signal_endpoint_deactivate('twilio', $1, $2, $3, 'reassigned')", [ACCT, [a.hmacs[0]], new Date(Date.now() - 5 * hr)]);
      await e.owner.query("SELECT signal_endpoint_activate($1, 'twilio', $2, $3, $4::smallint, 'src-B', $5)", [e.tenantB, ACCT, [a.hmacs[0]], a.version, new Date(Date.now() - 5 * hr)]);
      const early = msg("STOP", new Date(Date.now() - 8 * hr)), late = msg("STOP", new Date(Date.now() - 3 * hr), "+15555550188");
      const deps = { reconciler: rec, provider: provider([early, late]), suppression: sp.port, endpointRing: r.endpoint };
      const A = await reconcileInboundSms(deps, { tenantId: e.tenantA, accountRef: ACCT, sourceRef: "src-A", since, until });
      expect(A).toMatchObject({ status: "recorded", counts: { recovered: 1, matched: 1 } });
      expect(sp.recorded).toEqual([`${e.tenantA}|${normalizePhone(CUST).value}`]);                  // only the early STOP, only for A
      const B = await reconcileInboundSms({ ...deps, suppression: suppression().port }, { tenantId: e.tenantB, accountRef: ACCT, sourceRef: "src-B", since, until });
      expect(B).toMatchObject({ status: "recorded", counts: { recovered: 1 } });
      await rec.close();
    });
  }, 120_000);

  it("uncertain deliveries are decided from provider evidence, never retried; an accepted decision needs a provider ref", async () => {
    await withP3Scratch(async (e) => {
      const { rec } = await env(e);
      const run = await rec.record({ tenantId: e.tenantA, sourceSystem: "twilio_sms", sourceRef: "src-A", windowStart: new Date(Date.now() - 2 * hr), windowEnd: new Date(Date.now() - 60_000), listed: 0, matched: 0, recovered: 0, uncertain: 0, listingDigest: "d".repeat(64), cursor: "c" });
      const out = await resolveUncertainDeliveries({ reconciler: rec, provider: provider([]) }, run, ["d-ok", "d-no", "d-unknown", `dispatch:${randomUUID()}`]);
      expect(out).toEqual({ decided: 2, unresolved: 2 });
      const rows = (await e.owner.query("SELECT decision, provider_evidence_ref FROM signal_reconciliation_decisions ORDER BY decision, subject_ref")).rows;
      expect(rows.map((x) => x.decision).sort()).toEqual(["accepted_by_provider", "not_accepted_by_provider", "unresolved", "unresolved"]);
      await rec.close();
    });
  }, 120_000);
});
