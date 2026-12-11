import type pg from "pg";
import { describe, expect, it } from "vitest";
import { appendManualOutcome, attribute, effective, loadRevenueReport, MIN_SAMPLE, money, outcomeProblem, rate, loadEvents, type Ev } from "../../core/src/discovery";
import { seed } from "./discovery-seed";
import { applyFile, withP3Scratch, type P3Env } from "./p3-scratch";

// [S] Synthetic businesses and synthetic owner-recorded events on a disposable schema. Proves rules, honesty gates and persistence, not that Nodwright produces customers.
const d = (s: string) => new Date(s);
let n = 0;
const ev = (kind: string, at: string, amountCents: number | null = null, extra: Partial<Ev> = {}): Ev => ({ id: `ev${++n}`, kind, at: d(at), amountCents, source: "manual", ...extra });

describe("corrections (pure)", () => {
  it("a corrected entry stops counting; correcting the correction restores it; nothing is edited", () => {
    const rev = ev("revenue_collected", "2026-11-02T00:00:00Z", 100000);
    const c1 = ev("outcome_corrected", "2026-11-03T00:00:00Z", null, { correctsId: rev.id });
    expect(money(effective([rev, c1])).collectedCents).toBe(0);
    const c2 = ev("outcome_corrected", "2026-11-04T00:00:00Z", null, { correctsId: c1.id });
    expect(money(effective([rev, c1, c2])).collectedCents).toBe(100000);
  });
});
describe("money buckets and refunds (pure)", () => {
  it("booked, invoiced and collected stay separate; refunds reduce net; confirmed vs manual are split", () => {
    const m = money([ev("revenue_booked", "2026-11-01T00:00:00Z", 500000), ev("revenue_invoiced", "2026-11-02T00:00:00Z", 300000), ev("revenue_collected", "2026-11-03T00:00:00Z", 100000), ev("revenue_collected", "2026-11-04T00:00:00Z", 50000, { source: "payment_confirmed" }), ev("repeat_business", "2026-12-01T00:00:00Z", 20000), ev("refund_issued", "2026-12-02T00:00:00Z", 30000)]);
    expect(m).toMatchObject({ bookedCents: 500000, invoicedCents: 300000, collectedCents: 170000, confirmedCollectedCents: 50000, manualCollectedCents: 120000, refundedCents: 30000, netCollectedCents: 140000 });
  });
});
describe("attribution classes under a versioned policy (pure)", () => {
  const sale = [ev("customer_acquired", "2026-11-01T00:00:00Z"), ev("revenue_collected", "2026-11-02T00:00:00Z", 50000)];
  it("no interaction -> unattributed; interaction in window -> assisted, with the not-caused caveat", () => {
    expect(attribute(sale).attribution).toBe("unattributed");
    const o = attribute([ev("authorized_contact", "2026-10-01T00:00:00Z"), ...sale]); expect(o.attribution).toBe("assisted"); expect(o.reason).toMatch(/does not show Nodwright caused/);
  });
  it("the window is the policy's: the same history is assisted at 180 days and unattributed at 20", () => {
    const h = [ev("authorized_contact", "2026-09-01T00:00:00Z"), ...sale];
    expect(attribute(h, { version: 1, windowDays: 180 }).attribution).toBe("assisted"); expect(attribute(h, { version: 2, windowDays: 20 }).attribution).toBe("unattributed");
  });
  it("existing relationships are never credited, even with an earlier interaction", () => {
    expect(attribute([ev("existing_relationship", "2026-01-01T00:00:00Z"), ev("authorized_contact", "2026-10-01T00:00:00Z"), ...sale]).attribution).toBe("existing_customer");
  });
  it("customer-reported source is its own class and is not counted as assisted", () => {
    expect(attribute([ev("customer_reported_source", "2026-11-05T00:00:00Z", null), ...sale]).attribution).toBe("customer_reported");
  });
  it("a customer with no quote or appointment is fine; a deposit with no customer event derives the acquisition date and says so", () => {
    const o = attribute([ev("revenue_collected", "2026-11-02T00:00:00Z", 20000)]); expect(o).toMatchObject({ attribution: "unattributed", acquiredDerived: true });
  });
  it("interaction after the sale does not count; voided sales are not customers", () => {
    expect(attribute([...sale, ev("response_received", "2026-11-05T00:00:00Z")]).attribution).toBe("unattributed");
    const c = ev("customer_acquired", "2026-11-01T00:00:00Z"); expect(attribute([c, ev("outcome_corrected", "2026-11-02T00:00:00Z", null, { correctsId: c.id })]).attribution).toBe("not_a_customer");
  });
  it("rates are withheld below the preliminary floor and carry a no-significance note above it", () => {
    expect(rate(3, MIN_SAMPLE - 1).rate).toBeNull(); const r = rate(3, MIN_SAMPLE); expect(r.rate).toBeCloseTo(0.1, 6); expect(r.note).toMatch(/no confidence interval/);
  });
});
describe("ordering rules reflect real workflows (pure)", () => {
  const hist = (...e: Ev[]) => e;
  it("allows revenue and deposits without a prior customer, quote or appointment", () => {
    expect(outcomeProblem(hist(), "revenue_collected", 20000, undefined)).toBeNull(); expect(outcomeProblem(hist(), "customer_acquired", undefined, undefined)).toBeNull();
  });
  it("refunds need a note, cannot exceed net collected, and repeat needs first collected", () => {
    const h = hist(ev("revenue_collected", "2026-11-01T00:00:00Z", 10000));
    expect(outcomeProblem(h, "refund_issued", 5000, undefined)).toMatch(/why/); expect(outcomeProblem(h, "refund_issued", 20000, "x")).toMatch(/more than/); expect(outcomeProblem(h, "refund_issued", 10000, "damaged")).toBeNull();
    expect(outcomeProblem(hist(), "repeat_business", 100, undefined)).toMatch(/first collected/);
  });
  it("blocks an identical money entry within five minutes (double-click) but not a later one", () => {
    const now = d("2026-11-01T00:02:00Z"); const h = hist(ev("revenue_collected", "2026-11-01T00:00:00Z", 10000));
    expect(outcomeProblem(h, "revenue_collected", 10000, undefined, now)).toMatch(/identical/); expect(outcomeProblem(h, "revenue_collected", 10000, undefined, d("2026-11-01T01:00:00Z"))).toBeNull();
  });
  it("amount only on money kinds; duplicate customer rejected unless it was voided", () => {
    expect(outcomeProblem(hist(), "customer_acquired", 5, undefined)).toMatch(/Only money/); expect(outcomeProblem(hist(), "revenue_collected", undefined, undefined)).toMatch(/amount/);
    const c = ev("customer_acquired", "2026-11-01T00:00:00Z"); expect(outcomeProblem(hist(c), "customer_acquired", undefined, undefined)).toMatch(/already/);
    expect(outcomeProblem(hist(c, ev("outcome_corrected", "2026-11-02T00:00:00Z", null, { correctsId: c.id })), "customer_acquired", undefined, undefined)).toBeNull();
  });
});

const setup = async (e: P3Env, count: number) => {
  expect(await applyFile(e.owner, "0056_discovery_persistence.sql")).toBeUndefined(); expect(await applyFile(e.owner, "0057_discovery_budget.sql")).toBeUndefined();
  await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
  const a = await e.login("app", e.tenantA); const ents = await seed(e.owner, a, Array.from({ length: count }, (_, i) => `e${String(i + 1).padStart(4, "0")}`)); return { a, ents };
};
const ins = (c: pg.Client, ent: string, kind: string, o: { cents?: number; source?: string; ref?: string; idem?: string; corrects?: string } = {}) =>
  c.query("INSERT INTO discovery_outcome_events (tenant_id, entity_id, kind, actor_id, amount_cents, note, source, external_ref, idempotency_key, corrects_event_id) VALUES (current_setting('app.tenant_id')::uuid, $1, $2, 'Dee', $3, 'synthetic', $4, $5, $6, $7) RETURNING id", [ent, kind, o.cents ?? null, o.source ?? "manual", o.ref ?? null, o.idem ?? null, o.corrects ?? null]).then((r) => String(r.rows[0].id));

describe("outcomes and revenue report on a disposable PostgreSQL schema", () => {
  it("golden fixture: 60 businesses with corrections, refunds, history, future-dated entries and a very large amount; totals match an independent calculation and the whole report is pinned", async () => {
    await withP3Scratch(async (e) => {
      const { a, ents } = await setup(e, 60);
      const DAY = 86_400_000, t0 = Date.now();
      const at = (days: number) => new Date(t0 + days * DAY).toISOString();
      type Row = { ent: number; kind: string; days: number; cents?: number; id?: string; corrects?: string; key: string };
      const rows: Row[] = [];
      const add = (r: Omit<Row, "key">) => { const row = { ...r, key: `k${rows.length}` }; rows.push(row); return row; };
      for (let i = 0; i < 60; i++) {
        if (i % 2 === 0) add({ ent: i, kind: "authorized_contact", days: -100 - (i % 17) });
        if (i % 9 === 0) add({ ent: i, kind: "existing_relationship", days: -300 });
        if (i % 3 !== 2) { add({ ent: i, kind: "customer_acquired", days: -60 });
          const collected = add({ ent: i, kind: "revenue_collected", days: -50 + (i % 7), cents: i === 7 ? 987_654_321 : 12_345 + i * 777 });
          if (i % 4 === 0) add({ ent: i, kind: "revenue_booked", days: -55, cents: 50_000 + i * 100 });
          if (i % 6 === 0) add({ ent: i, kind: "revenue_invoiced", days: -52, cents: 40_000 + i * 90 });
          if (i % 7 === 0) add({ ent: i, kind: "refund_issued", days: -20, cents: 1_000 + i });
          if (i % 5 === 0) { const c1 = add({ ent: i, kind: "outcome_corrected", days: -40, corrects: collected.key }); if (i % 10 === 0) add({ ent: i, kind: "outcome_corrected", days: -39, corrects: c1.key }); }
          if (i % 11 === 0) add({ ent: i, kind: "revenue_collected", days: 30, cents: 77_700 });      // future-dated
          if (i % 13 === 0) add({ ent: i, kind: "revenue_collected", days: -400, cents: 33_300 });     // old history
        }
      }
      const ids = new Map<string, string>();
      for (const r of rows) {                                                                      // corrections point at real ids, so insert in order
        const res = await e.owner.query("INSERT INTO discovery_outcome_events (tenant_id, entity_id, kind, actor_id, amount_cents, note, source, occurred_at, corrects_event_id) VALUES (current_setting('app.tenant_id')::uuid, $1, $2, 'Dee', $3, 'synthetic', 'manual', $4, $5) RETURNING id", [ents[r.ent]!, r.kind, r.cents ?? null, at(r.days), r.corrects ? ids.get(r.corrects)! : null]);
        ids.set(r.key, String(res.rows[0]!.id));
      }
      // Independent calculation straight from the rows above: an entry is void if some correction that is not itself void points at it.
      const voided = (key: string): boolean => rows.some((c) => c.corrects === key && !voided(c.key));
      const live = rows.filter((r) => r.kind !== "outcome_corrected" && !voided(r.key));
      const sum = (kinds: string[]) => live.filter((r) => kinds.includes(r.kind)).reduce((n, r) => n + (r.cents ?? 0), 0);
      const collected = sum(["revenue_collected", "repeat_business"]), refunded = sum(["refund_issued"]);
      const report = await loadRevenueReport(a);
      expect(Math.round(report.revenue.collectedUsd * 100)).toBe(collected);
      expect(Math.round(report.revenue.refundedUsd * 100)).toBe(refunded);
      expect(Math.round(report.revenue.netCollectedUsd * 100)).toBe(collected - refunded);
      expect(Math.round(report.revenue.bookedUsd * 100)).toBe(sum(["revenue_booked"]));
      expect(Math.round(report.revenue.invoicedUsd * 100)).toBe(sum(["revenue_invoiced"]));
      expect(report.funnel.discovered).toBe(60);
      expect(report.funnel.customers).toBe(new Set(live.filter((r) => r.kind === "customer_acquired").map((r) => r.ent)).size);
      expect(collected).toBeGreaterThan(987_654_321);                                              // the very large amount is in there, exactly
      // The whole report, pinned: any change to a number, a label or a rule in the financial path shows up here.
      const { ...pinned } = report;
      expect(pinned).toMatchSnapshot();
    }, { applyUp: false });
  }, 180_000);

  it("report separates classes and money buckets, withholds ROI/cost-per-customer when costs are incomplete, never reports a definitive ROI or contribution profit", async () => {
    await withP3Scratch(async (e) => {
      const { a, ents } = await setup(e, 5);
      const empty = await loadRevenueReport(a); expect(empty.roi.limitedEstimate).toBeNull(); expect(empty.costPerAcquiredCustomer.label).toBe("withheld"); expect(empty.funnel.customers).toBe(0); expect(empty.policy.version).toBe(0);
      await ins(a, ents[0]!, "authorized_contact"); await ins(a, ents[0]!, "customer_acquired"); const paid = await ins(a, ents[0]!, "revenue_collected", { cents: 120000 }); await ins(a, ents[0]!, "refund_issued", { cents: 20000 });
      await ins(a, ents[1]!, "customer_acquired"); await ins(a, ents[1]!, "revenue_collected", { cents: 80000 });
      await ins(a, ents[2]!, "existing_relationship"); await ins(a, ents[2]!, "customer_acquired"); await ins(a, ents[2]!, "revenue_collected", { cents: 60000 });
      await ins(a, ents[3]!, "customer_acquired"); const wrong = await ins(a, ents[3]!, "revenue_collected", { cents: 999900 }); await ins(a, ents[3]!, "outcome_corrected", { corrects: wrong }); await ins(a, ents[3]!, "revenue_booked", { cents: 400000 });
      const r = await loadRevenueReport(a);
      expect(r.revenue).toMatchObject({ collectedUsd: 2600, refundedUsd: 200, netCollectedUsd: 2400, bookedUsd: 4000, invoicedUsd: 0, confirmedCollectedUsd: 0, manuallyReportedCollectedUsd: 2600 });
      expect(r.attribution).toMatchObject({ assistedCustomers: 1, assistedNetUsd: 1000, unattributedCustomers: 2, existingCustomers: 1 });
      expect(r.cost.complete).toBe(false); expect(r.cost.note).toMatch(/not measured/); expect(r.roi.definitive).toBeNull(); expect(r.contributionProfit.usd).toBeNull();
      expect(r.attribution.disclosure).toMatch(/not incremental/);
      expect(paid).toBeTruthy();
      const ev = await loadEvents(a, ents[3]!); expect(effective(ev.get(ents[3]!)!).some((x) => x.id === wrong)).toBe(false);
      // measured scan + research cost gives only a LIMITED estimate that names what it leaves out
      await e.owner.query("ALTER TABLE discovery_scans DISABLE TRIGGER discovery_scan_guard"); await e.owner.query("UPDATE discovery_scans SET cost_usd_measured = 2.5"); await e.owner.query("ALTER TABLE discovery_scans ENABLE TRIGGER discovery_scan_guard"); // test-only
      const m = await loadRevenueReport(a); expect(m.costPerAcquiredCustomer.label).toBe("limited_estimate"); expect(m.costPerAcquiredCustomer.usd).toBeCloseTo(2.5, 6); expect(m.roi.limitedEstimate).not.toBeNull(); expect(m.roi.note).toMatch(/leaves out/); expect(m.roi.note).toMatch(/Do not read it as a definitive return/);
    }, { applyUp: false });
  }, 120_000);

  it("database rules: append-only, corrections point at a real entry, manual rows cannot be payment_confirmed, idempotency and external refs are unique, policies are versioned and append-only", async () => {
    await withP3Scratch(async (e) => {
      const { a, ents } = await setup(e, 3);
      const id = await ins(a, ents[0]!, "revenue_collected", { cents: 1000 });
      await expect(a.query("UPDATE discovery_outcome_events SET amount_cents = 1")).rejects.toThrow(); await expect(a.query("DELETE FROM discovery_outcome_events")).rejects.toThrow();
      await expect(ins(a, ents[0]!, "revenue_collected", { cents: 1000, source: "payment_confirmed", ref: "pi_1" })).rejects.toThrow(/payment reconciliation role/);
      await expect(ins(a, ents[0]!, "outcome_corrected")).rejects.toThrow(); // needs corrects_event_id
      await expect(ins(a, ents[0]!, "revenue_collected", { cents: 0 })).rejects.toThrow(); await expect(ins(a, ents[0]!, "customer_acquired", { cents: 5 })).rejects.toThrow();
      await ins(a, ents[0]!, "revenue_booked", { cents: 5, idem: "k1" }); await expect(ins(a, ents[0]!, "revenue_booked", { cents: 5, idem: "k1" })).rejects.toThrow();
      await expect(ins(a, ents[0]!, "outcome_corrected", { corrects: "00000000-0000-4000-8000-000000000000" })).rejects.toThrow();
      const b = await e.login("app", e.tenantB); await expect(b.query("INSERT INTO discovery_outcome_events (tenant_id, entity_id, kind, actor_id, corrects_event_id) VALUES (current_setting('app.tenant_id')::uuid, $1, 'outcome_corrected', 'x', $2)", [ents[0], id])).rejects.toThrow(); // another workspace's entry
      await a.query("INSERT INTO discovery_attribution_policies (tenant_id, version, window_days, reason, created_by) VALUES (current_setting('app.tenant_id')::uuid, 1, 90, 'shorter window', 'Dee')");
      await expect(a.query("INSERT INTO discovery_attribution_policies (tenant_id, version, window_days, reason, created_by) VALUES (current_setting('app.tenant_id')::uuid, 2, 3, 'too short', 'Dee')")).rejects.toThrow();
      await expect(a.query("UPDATE discovery_attribution_policies SET window_days = 400")).rejects.toThrow();
      const r = await loadRevenueReport(a); expect(r.policy).toMatchObject({ version: 1, windowDays: 90 });
      expect((await loadRevenueReport(b)).funnel.discovered).toBe(0);
      expect(String(await applyFile(e.owner, "0056_discovery_persistence.down.sql"))).toMatch(/rollback refused/); // sources exist: rollback refuses rather than cascade-deleting
    }, { applyUp: false });
  }, 120_000);

  it("group rates need MIN_SAMPLE businesses; tenant B sees none of it", async () => {
    await withP3Scratch(async (e) => {
      const { a, ents } = await setup(e, MIN_SAMPLE + 2);
      for (const id of ents.slice(0, 6)) await ins(a, id, "response_received");
      const r = await loadRevenueReport(a); expect(r.groups.byCategory.reduce((x, g) => x + g.discovered, 0)).toBe(MIN_SAMPLE + 2);
      for (const g of r.groups.byCategory) { if (g.discovered < MIN_SAMPLE) expect(g.responded.rate).toBeNull(); else expect(g.responded.rate).not.toBeNull(); }
      expect(r.learning.note).toMatch(/Nothing is learned automatically/);
    }, { applyUp: false });
  }, 120_000);
});

describe("owner-reported entries are idempotent and rule-checked (database)", () => {
  it("the same idempotency key records once; a replay reports duplicate; a rule violation records nothing; the row is labelled manual", async () => {
    await withP3Scratch(async (e) => {
      const { a, ents } = await setup(e, 2);
      const base = { entityId: ents[0]!, actor: "Dee" };
      expect(await appendManualOutcome(a, { ...base, kind: "customer_acquired", idempotencyKey: "key-1" })).toEqual({ duplicate: false, problem: null });
      expect(await appendManualOutcome(a, { ...base, kind: "customer_acquired", idempotencyKey: "key-1" })).toEqual({ duplicate: true });   // replayed request: nothing new, no error
      expect(Number((await a.query("SELECT count(*) n FROM discovery_outcome_events WHERE kind = 'customer_acquired'")).rows[0].n)).toBe(1);
      expect(await appendManualOutcome(a, { ...base, kind: "customer_acquired" })).toMatchObject({ duplicate: false, problem: expect.stringMatching(/already recorded as a customer/) });   // no key: the ordering rule still applies
      expect(await appendManualOutcome(a, { ...base, kind: "refund_issued", cents: 5000, note: "x" })).toMatchObject({ problem: expect.stringMatching(/more than the net amount/) });
      expect(Number((await a.query("SELECT count(*) n FROM discovery_outcome_events")).rows[0].n)).toBe(1);   // violations wrote nothing
      expect((await a.query("SELECT source, actor_id FROM discovery_outcome_events")).rows).toEqual([{ source: "manual", actor_id: "Dee" }]);
    }, { applyUp: false });
  }, 120_000);
});
