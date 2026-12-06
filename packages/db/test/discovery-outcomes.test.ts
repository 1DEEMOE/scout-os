import type pg from "pg";
import { describe, expect, it } from "vitest";
import { attribute, loadRevenueReport, MIN_SAMPLE, outcomeProblem, rate, recordOutcome, type Ev } from "../../core/src/discovery";
import { queue, seed } from "./discovery-seed";
import { applyFile, withP3Scratch, type P3Env } from "./p3-scratch";

// [S] Synthetic businesses and synthetic owner-recorded events on a disposable schema. Proves attribution rules, honesty gates and persistence, not that Nodwright produces customers.
const d = (s: string) => new Date(s);
const ev = (kind: string, at: string, amountCents: number | null = null): Ev => ({ kind, at: d(at), amountCents });

describe("attribution rule (pure)", () => {
  it("a customer with no recorded interaction is NOT credited, and revenue stays unattributed", () => {
    const o = attribute([ev("customer_acquired", "2026-12-01T00:00:00Z"), ev("revenue_collected", "2026-12-02T00:00:00Z", 50000)]);
    expect(o).toMatchObject({ attribution: "unattributed", assistedRevenueCents: 0, revenueCents: 50000 });
  });
  it("interaction before the sale within the window is credited as assisted, with a caveat in the reason", () => {
    const o = attribute([ev("authorized_contact", "2026-10-01T00:00:00Z"), ev("customer_acquired", "2026-11-01T00:00:00Z"), ev("revenue_collected", "2026-11-02T00:00:00Z", 100000), ev("repeat_business", "2026-12-02T00:00:00Z", 25000)]);
    expect(o).toMatchObject({ attribution: "assisted", assistedRevenueCents: 125000 }); expect(o.reason).toMatch(/anyway/);
  });
  it("interaction AFTER the sale, or older than the window, does not count", () => {
    expect(attribute([ev("customer_acquired", "2026-11-01T00:00:00Z"), ev("response_received", "2026-11-05T00:00:00Z")]).attribution).toBe("unattributed");
    expect(attribute([ev("authorized_contact", "2026-01-01T00:00:00Z"), ev("customer_acquired", "2026-11-01T00:00:00Z")]).attribution).toBe("unattributed");
  });
  it("no customer, no attribution", () => { expect(attribute([ev("authorized_contact", "2026-10-01T00:00:00Z")]).attribution).toBe("not_a_customer"); });
  it("rates are withheld below the minimum sample", () => {
    expect(rate(3, MIN_SAMPLE - 1)).toMatchObject({ rate: null }); expect(rate(3, MIN_SAMPLE).rate).toBeCloseTo(0.1, 6);
  });
});

const setup = async (e: P3Env, n: number) => {
  expect(await applyFile(e.owner, "0056_discovery_persistence.sql")).toBeUndefined(); expect(await applyFile(e.owner, "0057_discovery_budget.sql")).toBeUndefined();
  await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
  const a = await e.login("app", e.tenantA); const ents = await seed(e.owner, a, Array.from({ length: n }, (_, i) => `e${String(i + 1).padStart(4, "0")}`)); void queue; return { a, ents };
};
const ev2 = (c: pg.Client, ent: string, kind: string, amountCents?: number) => recordOutcome(c, ent, kind, "Dee", { amountCents, note: "synthetic" });

describe("outcomes and revenue report on a disposable PostgreSQL schema", () => {
  it("order rules; honest empty report; credited vs unattributed customers; ROI and cost per customer withheld while scan cost is unmeasured", async () => {
    await withP3Scratch(async (e) => {
      const { a, ents } = await setup(e, 4);
      const empty = await loadRevenueReport(a); expect(empty.estimatedRoi.value).toBeNull(); expect(empty.costPerAcquiredCustomerUsd).toBeNull(); expect(empty.learning.ready).toBe(false); expect(empty.funnel.customers).toBe(0);
      expect(await outcomeProblem(a, ents[0]!, "revenue_collected", 100, undefined)).toMatch(/customer before/); expect(await outcomeProblem(a, ents[0]!, "repeat_business", 10, undefined)).toMatch(/first revenue/);
      expect(await outcomeProblem(a, ents[0]!, "authorized_contact", undefined, undefined)).toMatch(/note/); expect(await outcomeProblem(a, ents[0]!, "customer_acquired", 5, undefined)).toMatch(/Only revenue/);
      expect(await outcomeProblem(a, ents[0]!, "customer_acquired", undefined, undefined)).toBeNull();
      // entity 0: credited customer with revenue; entity 1: customer with no interaction (unattributed); entity 2: responded only; entity 3: nothing
      await ev2(a, ents[0]!, "authorized_contact"); await ev2(a, ents[0]!, "response_received"); await ev2(a, ents[0]!, "customer_acquired"); await ev2(a, ents[0]!, "revenue_collected", 120000);
      await ev2(a, ents[1]!, "customer_acquired"); await ev2(a, ents[1]!, "revenue_collected", 80000);
      await ev2(a, ents[2]!, "response_received");
      expect(await outcomeProblem(a, ents[0]!, "customer_acquired", undefined, undefined)).toMatch(/already/);
      const r = await loadRevenueReport(a);
      expect(r.funnel).toMatchObject({ discovered: 4, contacted: 1, responded: 2, customers: 2, revenueRecorded: 2 });
      expect(r.attribution).toMatchObject({ assistedCustomers: 1, unattributedCustomers: 1, assistedRevenueUsd: 1200, unattributedRevenueUsd: 800 });
      expect(r.cost.complete).toBe(false); expect(r.costPerAcquiredCustomerUsd).toBeNull(); expect(r.estimatedRoi.value).toBeNull(); expect(r.estimatedRoi.note).toMatch(/Not shown/); // the scan reported no cost: derived numbers are withheld, not guessed
      await e.owner.query("ALTER TABLE discovery_scans DISABLE TRIGGER discovery_scan_guard"); await e.owner.query("UPDATE discovery_scans SET cost_usd_measured = 2.5"); await e.owner.query("ALTER TABLE discovery_scans ENABLE TRIGGER discovery_scan_guard"); // test-only: simulate a measured extraction cost
      const m = await loadRevenueReport(a); expect(m.cost).toMatchObject({ complete: true, scanCostUsd: 2.5 }); expect(m.costPerAcquiredCustomerUsd).toBeCloseTo(2.5, 6); expect(m.estimatedRoi).toMatchObject({ label: "estimate" }); expect(m.estimatedRoi.value).toBeCloseTo((1200 - 2.5) / 2.5, 6);
    }, { applyUp: false });
  }, 120_000);

  it("group rates need MIN_SAMPLE businesses; below it they are null with a reason; the same data above it produces a rate; tenant B sees none of it", async () => {
    await withP3Scratch(async (e) => {
      const { a, ents } = await setup(e, MIN_SAMPLE + 2);
      for (const id of ents.slice(0, 6)) await ev2(a, id, "response_received");
      const r = await loadRevenueReport(a); const total = r.groups.byCategory.reduce((n, g) => n + g.discovered, 0); expect(total).toBe(MIN_SAMPLE + 2);
      for (const g of r.groups.byCategory) { if (g.discovered < MIN_SAMPLE) { expect(g.responded.rate).toBeNull(); expect(g.responded.note).toMatch(/at least/); } else expect(g.responded.rate).not.toBeNull(); }
      expect(r.learning.ready).toBe(true); expect(r.learning.note).toMatch(/Nothing is learned automatically/);
      const b = await e.login("app", e.tenantB); const rb = await loadRevenueReport(b); expect(rb.funnel.discovered).toBe(0); expect(rb.funnel.responded).toBe(0);
      await expect(b.query("INSERT INTO discovery_outcome_events (tenant_id, entity_id, kind, actor_id) VALUES (current_setting('app.tenant_id')::uuid, $1, 'saved', 'x')", [ents[0]])).rejects.toThrow(); // another workspace's entity
      await expect(a.query("UPDATE discovery_outcome_events SET kind = 'saved'")).rejects.toThrow(); await expect(a.query("DELETE FROM discovery_outcome_events")).rejects.toThrow(); // append-only
    }, { applyUp: false });
  }, 120_000);
});
