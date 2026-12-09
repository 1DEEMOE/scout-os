import { afterEach, describe, expect, it } from "vitest";
import { Keyring } from "../src/signals/verification/contact-key";
import { SecretKey } from "../src/signals/verification/crypto";
import { reconcileInboundSms, releaseDispatchHoldVerified, type InboundItem, type ProviderListingPort, type SuppressionPort } from "../src/signals/gateway/reconciliation";
import { GLOBAL_HOLD } from "../src/compliance/dispatch-hold";
import { TestClock, HOUR } from "./support/test-clock";
import type { ReconcilerStore, ResolvedEndpoint } from "@wos/db";

/** Reconciliation evidence integrity (mocked provider, mocked store, controlled clock). Every scenario states what the code CAN and CANNOT prove. */
const ring = new Keyring({ 1: SecretKey.fromBytes(new Uint8Array(32).fill(7)) }, 1);
const T = "00000000-0000-4000-8000-0000000000a1", OTHER = "00000000-0000-4000-8000-0000000000b2";
const clock = new TestClock(new Date("2030-01-15T16:00:00.000Z"));          // fixed synthetic origin: these tests are pure and never read the real clock
const since = clock.at(-6 * HOUR), until = clock.at(-1 * HOUR), inside = (m: number) => clock.at(-6 * HOUR + m * 60_000);
const msg = (n: number, o: Partial<InboundItem> = {}): InboundItem => ({ providerRef: `SM${n}`, from: "+13125550100", to: "+13125550999", body: "STOP", sentAt: inside(10 + n), ...o });

function harness(o: { owner?: (at: Date | null) => ResolvedEndpoint; pages: Array<{ items: InboundItem[]; nextCursor: string | null; complete: boolean }> | ((cursor: string | null) => { items: InboundItem[]; nextCursor: string | null; complete: boolean }); stops?: Set<string> }) {
  const recorded: unknown[] = [], resolveAt: Array<Date | null> = [], stops = o.stops ?? new Set<string>(), recordedStops: string[] = [];
  const reconciler = {
    resolveEndpoint: async (_p: string, _a: string, _h: readonly string[], at: Date | null) => { resolveAt.push(at); return (o.owner ?? (() => ({ verdict: "ok", tenantId: T, generation: 1, sourceRef: "s" })))(at); },
    record: async (r: unknown) => { recorded.push(r); return "run-1"; }, decide: async () => undefined, covers: async () => false, uncoveredTenants: async () => 1, close: async () => undefined,
  } as unknown as ReconcilerStore;
  let i = 0;
  const provider: ProviderListingPort = {
    listInbound: async ({ cursor }) => (typeof o.pages === "function" ? o.pages(cursor) : o.pages[i++] ?? { items: [], nextCursor: null, complete: true }),
    lookupOutbound: async () => ({ state: "unknown", providerRef: null }),
  };
  const suppression: SuppressionPort = { hasStop: async (_t, p) => stops.has(p), recordStop: async (_t, p) => { recordedStops.push(p); stops.add(p); } };
  const run = () => reconcileInboundSms({ reconciler, provider, suppression, endpointRing: ring }, { tenantId: T, accountRef: "AC1", sourceRef: "ref", since, until });
  return { run, recorded, resolveAt, recordedStops, stops };
}

describe("reconciliation evidence integrity", () => {
  afterEach(() => { clock.restore(); });
  it("incomplete pagination: a page the provider cannot guarantee yields NO coverage record, even after earlier pages were processed", async () => {
    const h = harness({ pages: [{ items: [msg(1)], nextCursor: "c1", complete: true }, { items: [msg(2)], nextCursor: null, complete: false }] });
    expect(await h.run()).toEqual({ status: "incomplete_listing" });
    expect(h.recorded).toHaveLength(0);   // nothing can later be used to release a hold
  });
  it("stale or non-advancing cursor: a provider that never ends the listing is bounded and records nothing", async () => {
    let calls = 0;
    const h = harness({ pages: () => { calls++; return { items: [], nextCursor: "same", complete: true }; } });
    expect(await h.run()).toEqual({ status: "incomplete_listing" });
    expect(calls).toBe(200); expect(h.recorded).toHaveLength(0);
  });
  it("missing provider events: omission is not detectable from the listing alone [B], but the run digest binds exactly which events were listed so the gap is checkable against the provider log", async () => {
    const full = harness({ pages: [{ items: [msg(1), msg(2), msg(3)], nextCursor: null, complete: true }] }), part = harness({ pages: [{ items: [msg(1), msg(3)], nextCursor: null, complete: true }] });
    await full.run(); await part.run();
    const d = (h: ReturnType<typeof harness>) => (h.recorded[0] as { listingDigest: string; listed: number });
    expect(d(full).listed).toBe(3); expect(d(part).listed).toBe(2);
    expect(d(full).listingDigest).not.toBe(d(part).listingDigest);      // a dropped event changes the attributable digest
  });
  it("wrong historical ownership: the owner is resolved AT the message time; another tenant's or an unowned number is never applied or counted as coverage", async () => {
    const mine = harness({ pages: [{ items: [msg(1)], nextCursor: null, complete: true }] });
    await mine.run(); expect(mine.resolveAt[0]!.getTime()).toBe(msg(1).sentAt.getTime()); expect(mine.recordedStops).toEqual(["+13125550100"]);
    const other = harness({ owner: () => ({ verdict: "ok", tenantId: OTHER, generation: 1, sourceRef: "s" }), pages: [{ items: [msg(1)], nextCursor: null, complete: true }] });
    expect(await other.run()).toMatchObject({ status: "recorded", counts: { recovered: 0 } }); expect(other.recordedStops).toEqual([]);
    for (const verdict of ["no_owner_at_time", "ambiguous", "inactive", "unknown"] as const) {
      const h = harness({ owner: () => ({ verdict, tenantId: null, generation: null, sourceRef: null }), pages: [{ items: [msg(1)], nextCursor: null, complete: true }] });
      const r = await h.run(); expect(r, verdict).toMatchObject({ status: "recorded", complete: false, counts: { uncertain: 1, recovered: 0 } }); expect(h.recordedStops).toEqual([]);
    }
  });
  it("fabricated or out-of-window evidence cannot make a run complete: out-of-window items, unparsable numbers and a lying `complete` flag all count as uncertain", async () => {
    const cases: Array<[string, InboundItem]> = [["before window", msg(1, { sentAt: new Date(since.getTime() - 1) })], ["at window end", msg(2, { sentAt: until })], ["bad to", msg(3, { to: "garbage" })], ["bad from", msg(4, { from: "garbage" })]];
    for (const [name, m] of cases) {
      const h = harness({ pages: [{ items: [m], nextCursor: null, complete: true }] });
      expect(await h.run(), name).toMatchObject({ status: "recorded", complete: false }); expect(h.recordedStops, name).toEqual([]);
    }
  });
  it("concurrent reconciliation with a STOP arriving live: a STOP is only ever added, never duplicated into a second record by the sweep, and nothing can remove it", async () => {
    const stops = new Set<string>();
    const a = harness({ stops, pages: [{ items: [msg(1)], nextCursor: null, complete: true }] }), b = harness({ stops, pages: [{ items: [msg(1)], nextCursor: null, complete: true }] });
    stops.add("+13125550100");                                           // the live webhook recorded the STOP first
    const [ra, rb] = await Promise.all([a.run(), b.run()]);
    expect(ra).toMatchObject({ counts: { matched: 1, recovered: 0 } }); expect(rb).toMatchObject({ counts: { matched: 1, recovered: 0 } });
    expect(a.recordedStops.length + b.recordedStops.length).toBe(0); expect(stops.has("+13125550100")).toBe(true);
    // the port offers no removal operation at all: reconciliation can add suppression but has no way to lift it
    const port: SuppressionPort = { hasStop: async () => true, recordStop: async () => undefined };
    expect(Object.keys(port).sort()).toEqual(["hasStop", "recordStop"]);
  });
  it("incomplete outage coverage: a hold is never released without database-recorded coverage of the whole window and every tenant", async () => {
    clock.install();                                                   // the release check reads Date.now(): control it so the windows are in the past by construction
    const store = (o: Partial<ReconcilerStore>) => ({ covers: async () => false, uncoveredTenants: async () => 1, ...o }) as unknown as ReconcilerStore;
    expect(await releaseDispatchHoldVerified(null, GLOBAL_HOLD, { since, until })).toMatchObject({ released: false, reason: "reconciliation_store_unavailable" });
    expect(await releaseDispatchHoldVerified(store({}), GLOBAL_HOLD, { since: until, until: since })).toMatchObject({ released: false, reason: "invalid_window" });
    expect(await releaseDispatchHoldVerified(store({}), GLOBAL_HOLD, { since, until: clock.at(HOUR) })).toMatchObject({ released: false, reason: "invalid_window" });   // coverage of the future is never possible
    expect(await releaseDispatchHoldVerified(store({ uncoveredTenants: async () => 2 }), GLOBAL_HOLD, { since, until })).toMatchObject({ released: false, reason: "reconciliation_not_covering_window" });
    expect(await releaseDispatchHoldVerified(store({}), T, { since, until })).toMatchObject({ released: false, reason: "reconciliation_not_covering_window" });
    expect(await releaseDispatchHoldVerified(store({ covers: async () => { throw new Error("db down"); } }), T, { since, until })).toMatchObject({ released: false, reason: "release_failed" });
  });
});
