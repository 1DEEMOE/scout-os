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

// ---- Batch G closure: calendar edges, comparison integrity, corrections and refunds. Expectations are worked out by hand in the comments. ----
import { resolveTimezone } from "../src/discovery/period-report";
const UTC = "UTC";
const days = (b: { startMs: number; endMs: number }) => (b.endMs - b.startMs) / 86_400_000;

describe("calendar edges", () => {
  it("February has 29 days in a leap year and 28 otherwise", () => {
    expect(days(periodBounds("prev_month", Date.parse("2028-03-15T12:00:00Z"), UTC)!)).toBe(29);
    expect(days(periodBounds("prev_month", Date.parse("2027-03-15T12:00:00Z"), UTC)!)).toBe(28);
  });
  it("months of unequal length: December is 31 days, November 30", () => {
    expect(days(periodBounds("prev_month", Date.parse("2027-01-10T12:00:00Z"), UTC)!)).toBe(31);
    expect(days(periodBounds("prev_month", Date.parse("2026-12-10T12:00:00Z"), UTC)!)).toBe(30);
  });
  it("quarter-end: an instant before midnight belongs to the old quarter, midnight to the new one", () => {
    const now = Date.parse("2026-04-10T12:00:00Z"); const b = periodBounds("quarter", now, UTC)!;
    const w = world({ a: [ev("revenue_collected", "2026-03-31T23:59:59.999Z", 700), ev("revenue_collected", "2026-04-01T00:00:00.000Z", 30)] });
    expect(periodTotals(w, DEFAULT_POLICY, b, now).collectedCents).toBe(30);
  });
  it("year-end: Dec 31 and Jan 1 fall on different sides, and the workspace zone decides where midnight is", () => {
    const now = Date.parse("2027-01-05T12:00:00Z");
    const w = world({ a: [ev("revenue_collected", "2026-12-31T23:59:59Z", 5), ev("revenue_collected", "2027-01-01T03:00:00Z", 11)] });
    expect(periodTotals(w, DEFAULT_POLICY, periodBounds("ytd", now, UTC)!, now).collectedCents).toBe(11);
    expect(periodTotals(w, DEFAULT_POLICY, periodBounds("ytd", now, NY)!, now).collectedCents).toBe(0);   // 03:00Z is still Dec 31 in New York
  });
});

describe("comparison integrity (calendar days, never longer than the earlier period)", () => {
  const cmp = (key: Parameters<typeof comparisonBounds>[0], now: string, tz = UTC) => comparisonBounds(key, Date.parse(now), tz)!;
  it("February against January: the first 20 days, Jan 1 to Jan 21", () => {
    const c = cmp("month", "2026-02-20T12:00:00Z");
    expect(c.label).toBe("the first 20 days of last month");
    expect([iso(c.bounds.startMs), iso(c.bounds.endMs)]).toEqual(["2026-01-01T00:00:00.000Z", "2026-01-21T00:00:00.000Z"]);
  });
  it("March against February: 10 days fit inside 28", () => {
    const c = cmp("month", "2026-03-10T12:00:00Z");
    expect([iso(c.bounds.startMs), iso(c.bounds.endMs)]).toEqual(["2026-02-01T00:00:00.000Z", "2026-02-11T00:00:00.000Z"]);
  });
  it("March 30 against a 28-day February takes all of February and says the lengths differ, never spilling into March", () => {
    const c = cmp("month", "2026-03-30T12:00:00Z");
    expect(iso(c.bounds.endMs)).toBe("2026-03-01T00:00:00.000Z");
    expect(c.label).toContain("all of last month (28 days");
    expect(c.label).toContain("not the same length");
  });
  it("a leap February holds 29 days, so March 29 compares evenly", () => {
    const c = cmp("month", "2028-03-29T12:00:00Z");
    expect(c.label).toBe("the first 29 days of last month");
    expect(iso(c.bounds.endMs)).toBe("2028-03-01T00:00:00.000Z");
  });
  it("quarter to date: May 15 is day 45 of Q2, compared with Jan 1 to Feb 15", () => {
    const c = cmp("quarter", "2026-05-15T12:00:00Z");
    expect(c.label).toBe("the first 45 days of last quarter");
    expect([iso(c.bounds.startMs), iso(c.bounds.endMs)]).toEqual(["2026-01-01T00:00:00.000Z", "2026-02-15T00:00:00.000Z"]);
  });
  it("the last day of Q2 (91 days) is capped to the 90 days of a non-leap Q1", () => {
    const c = cmp("quarter", "2026-06-30T12:00:00Z");
    expect(iso(c.bounds.endMs)).toBe("2026-04-01T00:00:00.000Z");
    expect(c.label).toContain("all of last quarter (90 days");
  });
  it("year to date on Dec 31 of a leap year (366 days) is capped to the 365 days of the year before", () => {
    const c = cmp("ytd", "2028-12-31T12:00:00Z");
    expect(iso(c.bounds.endMs)).toBe("2028-01-01T00:00:00.000Z");
    expect(c.label).toContain("all of last year (365 days");
  });
  it("year to date mid-year compares the same number of days: Jan 1 to Jan 5 against the year before", () => {
    const c = cmp("ytd", "2027-01-05T12:00:00Z");
    expect(c.label).toBe("the first 5 days of last year");
    expect([iso(c.bounds.startMs), iso(c.bounds.endMs)]).toEqual(["2026-01-01T00:00:00.000Z", "2026-01-06T00:00:00.000Z"]);
  });
  it("across a daylight-saving change both spans are 7 calendar days even though one is an hour shorter", () => {
    const now = Date.parse("2026-03-09T16:00:00Z");                 // the day after New York springs forward
    const cur = periodBounds("last7", now, NY)!; const c = comparisonBounds("last7", now, NY)!;
    expect(iso(cur.startMs)).toBe("2026-03-03T05:00:00.000Z");
    expect(iso(cur.endMs)).toBe("2026-03-10T04:00:00.000Z");
    expect((cur.endMs - cur.startMs) / 3_600_000).toBe(167);       // 7 calendar days, one of them 23 hours
    expect((c.bounds.endMs - c.bounds.startMs) / 3_600_000).toBe(168);
  });
  it("tells the reader how days are counted", () => { expect(cmp("last7", "2026-12-07T17:00:00Z").note).toContain("calendar days"); });
});

describe("time zone resolution and changes", () => {
  it("falls back to UTC for a missing or invalid zone and says so", () => {
    expect(resolveTimezone(null)).toEqual({ tz: "UTC", isDefault: true });
    expect(resolveTimezone("Not/AZone")).toEqual({ tz: "UTC", isDefault: true });
    expect(resolveTimezone("")).toEqual({ tz: "UTC", isDefault: true });
    expect(resolveTimezone("America/New_York")).toEqual({ tz: "America/New_York", isDefault: false });
  });
  it("changing the zone moves a boundary event between months but never changes all-history", () => {
    const w = world({ a: [ev("revenue_collected", "2026-11-30T23:30:00Z", 4_200)] });
    const total = (tz: string, k: "prev_month" | "month" | "all") => periodTotals(w, DEFAULT_POLICY, periodBounds(k, NOW, tz), NOW).collectedCents;
    expect(total("America/New_York", "prev_month")).toBe(4_200);   // Nov 30, 18:30 local
    expect(total("Asia/Tokyo", "prev_month")).toBe(0);              // Dec 1, 08:30 local
    expect(total("Asia/Tokyo", "month")).toBe(4_200);
    expect(total("America/New_York", "all")).toBe(total("Asia/Tokyo", "all"));
  });
});

describe("corrections and refunds", () => {
  const nov = periodBounds("prev_month", NOW, NY)!;
  it("correcting a correction restores the original; both corrections are counted where recorded", () => {
    const w = world({ a: [ev("revenue_collected", "2026-11-10T15:00:00Z", 10_000, undefined, "p"), ev("outcome_corrected", "2026-11-20T15:00:00Z", null, "p", "c1"), ev("outcome_corrected", "2026-11-25T15:00:00Z", null, "c1", "c2")] });
    const t = periodTotals(w, DEFAULT_POLICY, nov, NOW);
    expect([t.collectedCents, t.correctionsRecorded]).toEqual([10_000, 2]);
  });
  it("partial refunds add up: 100,000 collected, then 25,000 and 15,000 refunded in December", () => {
    const w = world({ a: [ev("customer_acquired", "2026-11-02T15:00:00Z"), ev("revenue_collected", "2026-11-03T15:00:00Z", 100_000), ev("refund_issued", "2026-12-02T15:00:00Z", 25_000), ev("refund_issued", "2026-12-04T15:00:00Z", 15_000)] });
    const dec = periodTotals(w, DEFAULT_POLICY, periodBounds("month", NOW, NY)!, NOW);
    expect([dec.refundedCents, dec.netRecordedCents, dec.refundsRecorded]).toEqual([40_000, -40_000, 2]);
    expect(periodTotals(w, DEFAULT_POLICY, null, NOW).netRecordedCents).toBe(60_000);
  });
  it("a refund after a corrected payment only reduces what is still counted: 100,000 voided, 50,000 kept, 10,000 refunded", () => {
    const w = world({ a: [ev("revenue_collected", "2026-11-03T15:00:00Z", 100_000, undefined, "bad"), ev("revenue_collected", "2026-11-04T15:00:00Z", 50_000), ev("outcome_corrected", "2026-11-05T15:00:00Z", null, "bad"), ev("refund_issued", "2026-11-06T15:00:00Z", 10_000)] });
    expect(periodTotals(w, DEFAULT_POLICY, nov, NOW).netRecordedCents).toBe(40_000);
  });
  it("a correction dated in the future does not void anything yet, and is counted as future-dated", () => {
    const w = world({ a: [ev("revenue_collected", "2026-11-15T15:00:00Z", 9_000, undefined, "p"), ev("outcome_corrected", "2026-12-20T15:00:00Z", null, "p")] });
    const t = periodTotals(w, DEFAULT_POLICY, nov, NOW);
    expect([t.collectedCents, t.futureDated, t.correctionsRecorded]).toEqual([9_000, 1, 0]);
  });
  it("a late-recorded old sale lands in the period it was recorded, and the earlier period stays as reported", () => {
    const w = world({ a: [ev("revenue_collected", "2026-12-05T15:00:00Z", 8_000)] });   // paid in November, recorded December 5
    expect(periodTotals(w, DEFAULT_POLICY, nov, NOW).collectedCents).toBe(0);
    expect(periodTotals(w, DEFAULT_POLICY, periodBounds("month", NOW, NY)!, NOW).collectedCents).toBe(8_000);
  });
});

describe("numeric range", () => {
  it("1,000 payments of the largest allowed size ($10,000,000 each) add exactly", () => {
    const w = world({ a: Array.from({ length: 1000 }, () => ev("revenue_collected", "2026-11-10T15:00:00Z", 1_000_000_000)) });
    expect(periodTotals(w, DEFAULT_POLICY, null, NOW).collectedCents).toBe(1_000_000_000_000);       // 10^12 cents, far below 2^53
  });
  it("a total beyond the exactly-representable range is refused, not shown wrong", () => {
    const w = world({ a: [ev("revenue_collected", "2026-11-10T15:00:00Z", 5_000_000_000_000_000), ev("revenue_collected", "2026-11-11T15:00:00Z", 5_000_000_000_000_000)] });
    expect(() => periodTotals(w, DEFAULT_POLICY, null, NOW)).toThrow(/outside the range/);
  });
});
