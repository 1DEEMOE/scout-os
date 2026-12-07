import { describe, expect, it } from "vitest";
import { buildPeriodReport, changePercent, comparisonBounds, periodBounds, periodTotals, zonedMidnight } from "../src/discovery/period-report";
import { DEFAULT_POLICY, type Ev } from "../src/discovery/outcomes";

const NY = "America/New_York";
const iso = (ms: number) => new Date(ms).toISOString();
const NOW = Date.parse("2026-12-07T17:00:00Z");   // Monday 12:00 in New York (EST)
let n = 0;
const ev = (kind: string, at: string, cents: number | null = null, correctsId?: string, id?: string): Ev => ({ id: id ?? `e${++n}`, kind, at: new Date(at), amountCents: cents, correctsId: correctsId ?? null });
const world = (m: Record<string, Ev[]>) => new Map(Object.entries(m));

describe("period boundaries (inclusive start, exclusive end, workspace time zone)", () => {
  it("today ends at the start of tomorrow, in local time", () => {
    const b = periodBounds("today", NOW, NY)!;
    expect([iso(b.startMs), iso(b.endMs)]).toEqual(["2026-12-07T05:00:00.000Z", "2026-12-08T05:00:00.000Z"]);
  });
  it("a spring-forward day is 23 hours and a fall-back day is 25", () => {
    const spring = periodBounds("today", Date.parse("2026-03-08T18:00:00Z"), NY)!;
    expect((spring.endMs - spring.startMs) / 3_600_000).toBe(23);
    const fall = periodBounds("today", Date.parse("2026-11-01T18:00:00Z"), NY)!;
    expect((fall.endMs - fall.startMs) / 3_600_000).toBe(25);
    expect(iso(zonedMidnight(2026, 11, 1, NY))).toBe("2026-11-01T04:00:00.000Z");
  });
  it("month, last month, quarter and year to date start where a person expects", () => {
    expect(iso(periodBounds("month", NOW, NY)!.startMs)).toBe("2026-12-01T05:00:00.000Z");
    const prev = periodBounds("prev_month", NOW, NY)!;
    expect([iso(prev.startMs), iso(prev.endMs)]).toEqual(["2026-11-01T04:00:00.000Z", "2026-12-01T05:00:00.000Z"]);
    expect(iso(periodBounds("quarter", NOW, NY)!.startMs)).toBe("2026-10-01T04:00:00.000Z");
    expect(iso(periodBounds("ytd", NOW, NY)!.startMs)).toBe("2026-01-01T05:00:00.000Z");
    expect(periodBounds("last7", NOW, NY)!.startMs).toBe(zonedMidnight(2026, 12, 1, NY));
    expect(periodBounds("all", NOW, NY)).toBeNull();
  });
  it("January looks back into the previous year", () => {
    const b = periodBounds("prev_month", Date.parse("2027-01-15T12:00:00Z"), "UTC")!;
    expect([iso(b.startMs), iso(b.endMs)]).toEqual(["2026-12-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z"]);
  });
  it("an event exactly at the start counts and one exactly at the end does not", () => {
    const b = periodBounds("prev_month", NOW, NY)!;
    const w = world({ a: [ev("revenue_collected", iso(b.startMs), 100), ev("revenue_collected", iso(b.endMs), 7_000)] });
    expect(periodTotals(w, DEFAULT_POLICY, b, NOW).collectedCents).toBe(100);
  });
});

describe("comparison periods are comparable and say what they are", () => {
  it("an unfinished month is compared with the same number of days of last month", () => {
    const c = comparisonBounds("month", NOW, NY)!;
    expect(c.label).toBe("the first 7 days of last month");
    expect([iso(c.bounds.startMs), iso(c.bounds.endMs)]).toEqual(["2026-11-01T04:00:00.000Z", "2026-11-08T05:00:00.000Z"]);
  });
  it("last month is compared with the whole month before; all history has no comparison", () => {
    expect(comparisonBounds("prev_month", NOW, NY)!.label).toBe("the month before");
    expect(comparisonBounds("all", NOW, NY)).toBeNull();
  });
  it("no percentage is made up: previous period empty, or current negative", () => {
    expect(changePercent(500, 0)).toBeNull();
    expect(changePercent(-50, 100)).toBeNull();
    expect(changePercent(150, 100)).toBe(50);
    expect(changePercent(0, 100)).toBe(-100);
  });
});

describe("period totals, with values worked out by hand", () => {
  // Expected, by hand: Nov net = 987,654,321 + 480,000 + 25,000 − 7,650 = 988,151,671 cents ($9,881,516.71); the voided $900 payment is excluded.
  const fixture = () => {
    const pay = ev("revenue_collected", "2026-11-15T15:00:00Z", 90_000, undefined, "fulton-pay");
    return world({
      midtown: [ev("authorized_contact", "2026-11-02T15:00:00Z"), ev("customer_acquired", "2026-11-05T15:00:00Z"), ev("revenue_collected", "2026-11-09T15:00:00Z", 987_654_321), ev("refund_issued", "2026-11-12T15:00:00Z", 7_650)],
      peachtree: [ev("authorized_contact", "2026-11-04T15:00:00Z"), ev("customer_acquired", "2026-11-08T15:00:00Z"), ev("revenue_collected", "2026-11-14T15:00:00Z", 480_000)],
      metro: [ev("customer_acquired", "2026-11-10T15:00:00Z"), ev("revenue_collected", "2026-11-11T15:00:00Z", 25_000)],
      fulton: [ev("customer_acquired", "2026-11-13T15:00:00Z"), pay, ev("outcome_corrected", "2026-12-02T15:00:00Z", null, "fulton-pay")],
    });
  };
  it("last month shows what is true now: the voided payment left it, exact to the cent", () => {
    const t = periodTotals(fixture(), DEFAULT_POLICY, periodBounds("prev_month", NOW, NY), NOW);
    expect(t.collectedCents).toBe(987_654_321 + 480_000 + 25_000);
    expect(t.refundedCents).toBe(7_650);
    expect(t.netRecordedCents).toBe(988_151_671);
    expect(t.assistedNetCents).toBe(987_654_321 - 7_650 + 480_000);
    expect(t.unattributedNetCents).toBe(25_000);
    expect(t.customersRecorded).toBe(4);
    expect(t.customersAssisted).toBe(2);
  });
  it("the correction is counted where it was recorded, not where the payment was", () => {
    const dec = periodTotals(fixture(), DEFAULT_POLICY, periodBounds("month", NOW, NY), NOW);
    expect(dec.correctionsRecorded).toBe(1);
    expect(dec.netRecordedCents).toBe(0);
    expect(periodTotals(fixture(), DEFAULT_POLICY, periodBounds("prev_month", NOW, NY), NOW).correctionsRecorded).toBe(0);
  });
  it("all history equals the sum of its periods", () => {
    const all = periodTotals(fixture(), DEFAULT_POLICY, null, NOW);
    expect(all.netRecordedCents).toBe(988_151_671);
    expect(all.collectedCents).toBe(periodTotals(fixture(), DEFAULT_POLICY, periodBounds("prev_month", NOW, NY), NOW).collectedCents + periodTotals(fixture(), DEFAULT_POLICY, periodBounds("month", NOW, NY), NOW).collectedCents);
  });
  it("a refund of an earlier sale makes a later period negative, and says so", () => {
    const w = world({ a: [ev("customer_acquired", "2026-11-05T15:00:00Z"), ev("revenue_collected", "2026-11-06T15:00:00Z", 50_000), ev("refund_issued", "2026-12-03T15:00:00Z", 12_000)] });
    expect(periodTotals(w, DEFAULT_POLICY, periodBounds("month", NOW, NY), NOW).netRecordedCents).toBe(-12_000);
    expect(periodTotals(w, DEFAULT_POLICY, periodBounds("prev_month", NOW, NY), NOW).netRecordedCents).toBe(50_000);
  });
  it("records dated after now are excluded and counted", () => {
    const w = world({ a: [ev("revenue_collected", "2026-12-20T15:00:00Z", 10_000)] });
    const t = periodTotals(w, DEFAULT_POLICY, null, NOW);
    expect([t.collectedCents, t.futureDated]).toEqual([0, 1]);
  });
  it("an empty period is zero activity, with no invented buckets", () => {
    const r = buildPeriodReport(world({}), DEFAULT_POLICY, "month", NOW, NY, false);
    expect(r.totals.netRecordedCents).toBe(0);
    expect(r.chart.buckets).toEqual([]);
  });
  it("cents add exactly, with no floating-point drift", () => {
    const w = world({ a: Array.from({ length: 1000 }, (_, i) => ev("revenue_collected", "2026-11-10T15:00:00Z", 10 + (i % 3))) });
    expect(periodTotals(w, DEFAULT_POLICY, null, NOW).collectedCents).toBe(Array.from({ length: 1000 }, (_, i) => 10 + (i % 3)).reduce((a, b) => a + b, 0));
  });
  it("a late-recorded outcome belongs to the day it was recorded", () => {
    const w = world({ a: [ev("revenue_collected", "2026-12-06T15:00:00Z", 1_000)] });
    expect(periodTotals(w, DEFAULT_POLICY, periodBounds("prev_month", NOW, NY), NOW).collectedCents).toBe(0);
    expect(periodTotals(w, DEFAULT_POLICY, periodBounds("last7", NOW, NY), NOW).collectedCents).toBe(1_000);
  });
});

describe("chart buckets", () => {
  it("only buckets with recorded money exist; weeks start on Monday", () => {
    const w = world({ a: [ev("revenue_collected", "2026-11-04T15:00:00Z", 100), ev("revenue_collected", "2026-11-05T15:00:00Z", 50), ev("refund_issued", "2026-11-20T15:00:00Z", 30)] });
    const r = buildPeriodReport(w, DEFAULT_POLICY, "prev_month", NOW, NY, false).chart;
    expect(r.size).toBe("week");
    expect(r.buckets.map((b) => [b.key, b.netCents])).toEqual([["2026-11-02", 150], ["2026-11-16", -30]]);
  });
});
