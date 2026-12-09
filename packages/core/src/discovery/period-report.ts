import { attribute, effective, type Attribution, type Ev, type Policy } from "./outcomes";

/**
 * PERIOD REPORTING POLICY (initial, one consistent policy; every figure on screen says which one it is).
 *
 * What the data holds: every outcome is one append-only event with ONE timestamp, `occurred_at`, which the application sets when the owner records it.
 * The owner is not asked for a separate business date. So today these dates are the same thing and the model cannot tell them apart:
 *   original business outcome date = date the outcome was recorded = `occurred_at` of that event.
 * Each date the directive names, and what this policy does with it:
 *   - Revenue (collected, repeat) and refund dates: the `occurred_at` of the revenue or refund event. That event belongs to that period.
 *   - Correction date: the `occurred_at` of the correction event. A correction voids the ORIGINAL event, so the original leaves its ORIGINAL period
 *     ("restated history": a period shows what is true now). The correction itself is counted separately as "adjustments recorded in the period".
 *     Both views are shown and labelled; they are never added together.
 *   - Attribution date: the business's acquisition date (explicit customer_acquired, else first money event), exactly as the all-time report uses.
 *     A business's attribution class is decided over its WHOLE history with the workspace policy, then applied to its money in the period.
 *   - Payment confirmation date: events with source payment_confirmed keep their own `occurred_at`; the app role cannot write them. Not separated here.
 * Not available (documented, not invented): a separate business date; the original period of a refund's underlying sale; workspace-local entry dates
 * before this policy. All money is integer cents, summed as integers. USD only: the outcome model stores no currency.
 * Events dated after `now` are excluded from every period and counted as future-dated.
 * Net recorded in a period = collected − refunds recorded in that period. It can be negative (a refund of an earlier sale), and says so.
 */
export type PeriodKey = "today" | "last7" | "last30" | "month" | "prev_month" | "quarter" | "ytd" | "all";
export const PERIODS: { key: PeriodKey; label: string }[] = [
  { key: "today", label: "Today" }, { key: "last7", label: "Last 7 days" }, { key: "last30", label: "Last 30 days" }, { key: "month", label: "This month" },
  { key: "prev_month", label: "Last month" }, { key: "quarter", label: "This quarter" }, { key: "ytd", label: "Year to date" }, { key: "all", label: "All recorded history" },
];
export const isPeriodKey = (v: unknown): v is PeriodKey => PERIODS.some((p) => p.key === v);

export interface Bounds { startMs: number; endMs: number }   // [start, end): inclusive start, exclusive end, UTC ms
interface Ymd { y: number; m: number; d: number }

/** Local calendar date of an instant in an IANA zone. */
// Intl formatters are expensive to construct; one per zone is reused (measured: constructing one per call dominated the report at tens of thousands of events).
const YMD = new Map<string, Intl.DateTimeFormat>(); const OFFSET = new Map<string, Intl.DateTimeFormat>();
const ymdFmt = (tz: string) => YMD.get(tz) ?? YMD.set(tz, new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" })).get(tz)!;
const offsetFmt = (tz: string) => OFFSET.get(tz) ?? OFFSET.set(tz, new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })).get(tz)!;
export function localYmd(ms: number, tz: string): Ymd {
  const p = ymdFmt(tz).formatToParts(new Date(ms));
  const g = (t: string) => Number(p.find((x) => x.type === t)!.value);
  return { y: g("year"), m: g("month"), d: g("day") };
}
/** Offset (ms) of a zone from UTC at an instant. */
function offsetMs(ms: number, tz: string): number {
  const p = offsetFmt(tz).formatToParts(new Date(ms));
  const g = (t: string) => Number(p.find((x) => x.type === t)!.value);
  return Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute"), g("second")) - Math.floor(ms / 1000) * 1000;
}
/** UTC instant of local midnight at the start of a date. Handles days that are 23 or 25 hours long. */
export function zonedMidnight(y: number, m: number, d: number, tz: string): number {
  const guess = Date.UTC(y, m - 1, d);
  let t = guess - offsetMs(guess, tz);
  t = guess - offsetMs(t, tz);
  return t;
}
const addDays = ({ y, m, d }: Ymd, n: number): Ymd => { const t = new Date(Date.UTC(y, m - 1, d + n)); return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() }; };
const startOf = (v: Ymd, tz: string) => zonedMidnight(v.y, v.m, v.d, tz);

/** The period as [start, end). To-date periods end at the start of tomorrow, so a record dated later today is not "future" until `now` passes it. */
export function periodBounds(key: PeriodKey, nowMs: number, tz: string): Bounds | null {
  const today = localYmd(nowMs, tz); const tomorrow = startOf(addDays(today, 1), tz);
  switch (key) {
    case "today": return { startMs: startOf(today, tz), endMs: tomorrow };
    case "last7": return { startMs: startOf(addDays(today, -6), tz), endMs: tomorrow };
    case "last30": return { startMs: startOf(addDays(today, -29), tz), endMs: tomorrow };
    case "month": return { startMs: startOf({ ...today, d: 1 }, tz), endMs: tomorrow };
    case "prev_month": { const first = { ...today, d: 1 }; const prev = first.m === 1 ? { y: first.y - 1, m: 12, d: 1 } : { y: first.y, m: first.m - 1, d: 1 }; return { startMs: startOf(prev, tz), endMs: startOf(first, tz) }; }
    case "quarter": return { startMs: startOf({ y: today.y, m: Math.floor((today.m - 1) / 3) * 3 + 1, d: 1 }, tz), endMs: tomorrow };
    case "ytd": return { startMs: startOf({ y: today.y, m: 1, d: 1 }, tz), endMs: tomorrow };
    case "all": return null;
  }
}

/** Whole calendar days between two local midnights (a 23- or 25-hour day still counts as one). */
function calendarDays(startMs: number, endMs: number, tz: string): number {
  const a = localYmd(startMs, tz), b = localYmd(endMs, tz);
  return Math.round((Date.UTC(b.y, b.m - 1, b.d) - Date.UTC(a.y, a.m - 1, a.d)) / 86_400_000);
}
/**
 * The comparable earlier period, and what it is. To-date periods are compared with the SAME NUMBER OF ELAPSED DAYS of the previous month, quarter or year,
 * so an unfinished month is never set against a finished one without saying so. Returns null where no comparison is meaningful (all history).
 */
export function comparisonBounds(key: PeriodKey, nowMs: number, tz: string): { bounds: Bounds; label: string; note: string } | null {
  const cur = periodBounds(key, nowMs, tz); if (!cur) return null;
  const today = localYmd(nowMs, tz);
  const NOTE = "Periods are compared by calendar days in your workspace time zone, not by hours, so a daylight-saving change does not shift them. Today counts as a whole day even though it is not over.";
  /** The earlier period starts at `from`, runs `days` calendar days, and never runs past `limitMs` (the start of the current month, quarter or year). */
  const span = (from: Ymd, days: number, label: string, limitMs?: number, whole?: string) => {
    const end = startOf(addDays(from, days), tz);
    if (limitMs !== undefined && end > limitMs) {
      const n = Math.round((limitMs - startOf(from, tz)) / 86_400_000);
      return { bounds: { startMs: startOf(from, tz), endMs: limitMs }, label: `all of ${whole} (${n} days, fewer than the ${days} days counted so far, so the two are not the same length)`, note: NOTE };
    }
    return { bounds: { startMs: startOf(from, tz), endMs: end }, label, note: NOTE };
  };
  const elapsed = calendarDays(cur.startMs, cur.endMs, tz);
  switch (key) {
    case "today": return span(addDays(today, -1), 1, "yesterday");
    case "last7": return span(addDays(today, -13), 7, "the 7 days before");
    case "last30": return span(addDays(today, -59), 30, "the 30 days before");
    case "prev_month": { const f = localYmd(cur.startMs, tz); const p = f.m === 1 ? { y: f.y - 1, m: 12, d: 1 } : { y: f.y, m: f.m - 1, d: 1 }; return { bounds: { startMs: startOf(p, tz), endMs: cur.startMs }, label: "the month before", note: NOTE }; }
    case "month": { const f = { ...today, d: 1 }; const p = f.m === 1 ? { y: f.y - 1, m: 12, d: 1 } : { y: f.y, m: f.m - 1, d: 1 }; return span(p, today.d, `the first ${today.d} day${today.d === 1 ? "" : "s"} of last month`, cur.startMs, "last month"); }
    case "quarter": { const qm = Math.floor((today.m - 1) / 3) * 3 + 1; const p = qm === 1 ? { y: today.y - 1, m: 10, d: 1 } : { y: today.y, m: qm - 3, d: 1 }; return span(p, elapsed, `the first ${elapsed} days of last quarter`, cur.startMs, "last quarter"); }
    case "ytd": return span({ y: today.y - 1, m: 1, d: 1 }, elapsed, `the first ${elapsed} days of last year`, cur.startMs, "last year");
    case "all": return null;
  }
}

export interface PeriodTotals {
  collectedCents: number; refundedCents: number; netRecordedCents: number;
  assistedNetCents: number; customerReportedNetCents: number; unattributedNetCents: number; existingNetCents: number;
  customersRecorded: number; customersAssisted: number;
  correctionsRecorded: number; refundsRecorded: number; futureDated: number;
}
export interface Bucket { key: string; label: string; collectedCents: number; refundedCents: number; netCents: number }

const inRange = (ms: number, b: Bounds | null, nowMs: number) => ms <= nowMs && (!b || (ms >= b.startMs && ms < b.endMs));
const MONEY_IN = new Set(["revenue_collected", "repeat_business"]);

/** Pure. Integer cents throughout. `byEntity` is every event of every business; attribution is decided over each business's whole history. */
export function periodTotals(byEntity: Map<string, Ev[]>, policy: Policy, b: Bounds | null, nowMs: number): PeriodTotals {
  const t: PeriodTotals = { collectedCents: 0, refundedCents: 0, netRecordedCents: 0, assistedNetCents: 0, customerReportedNetCents: 0, unattributedNetCents: 0, existingNetCents: 0, customersRecorded: 0, customersAssisted: 0, correctionsRecorded: 0, refundsRecorded: 0, futureDated: 0 };
  for (const every of byEntity.values()) {
    // A record dated after now has not happened yet: it is counted, then ignored everywhere, including a future-dated correction (it does not void anything yet).
    const all = every.filter((e) => e.at.getTime() <= nowMs); t.futureDated += every.length - all.length;
    const out = attribute(all, policy);
    for (const e of all) { if (e.kind === "outcome_corrected" && inRange(e.at.getTime(), b, nowMs)) t.correctionsRecorded += 1; }
    if (out.acquiredAt && out.attribution !== "not_a_customer" && inRange(out.acquiredAt.getTime(), b, nowMs)) { t.customersRecorded += 1; if (out.attribution === "assisted") t.customersAssisted += 1; }
    let net = 0;
    for (const e of effective(all)) {
      const ms = e.at.getTime(); if (!inRange(ms, b, nowMs)) continue;
      const c = e.amountCents ?? 0;
      if (MONEY_IN.has(e.kind)) { t.collectedCents += c; net += c; }
      else if (e.kind === "refund_issued") { t.refundedCents += c; t.refundsRecorded += 1; net -= c; }
    }
    if (out.attribution === "assisted") t.assistedNetCents += net; else if (out.attribution === "customer_reported") t.customerReportedNetCents += net;
    else if (out.attribution === "existing_customer") t.existingNetCents += net; else t.unattributedNetCents += net;
  }
  t.netRecordedCents = t.collectedCents - t.refundedCents;
  for (const v of [t.collectedCents, t.refundedCents, t.netRecordedCents, t.assistedNetCents, t.customerReportedNetCents, t.unattributedNetCents, t.existingNetCents]) if (!Number.isSafeInteger(v)) throw new Error("A total is outside the range this report can add exactly, so it is not shown.");
  return t;
}

/** Bucket size so a chart has a readable number of bars: days up to 14, weeks up to ~100 days, otherwise months. */
export function bucketSize(b: Bounds | null, firstMs: number, nowMs: number): "day" | "week" | "month" {
  const days = ((b ? Math.min(b.endMs, nowMs + 1) : nowMs) - (b ? b.startMs : firstMs)) / 86_400_000;
  return days <= 14 ? "day" : days <= 100 ? "week" : "month";
}
const pad = (n: number) => String(n).padStart(2, "0");
function bucketKey(ms: number, size: "day" | "week" | "month", tz: string): { key: string; label: () => string } {
  const v = localYmd(ms, tz);
  const lbl = (y: number, m: number, d: number, o: Intl.DateTimeFormatOptions) => () => new Date(Date.UTC(y, m - 1, d)).toLocaleString("en-US", { ...o, timeZone: "UTC" });
  if (size === "month") return { key: `${v.y}-${pad(v.m)}`, label: lbl(v.y, v.m, 1, { month: "short", year: "numeric" }) };
  if (size === "week") { const dow = (new Date(Date.UTC(v.y, v.m - 1, v.d)).getUTCDay() + 6) % 7; const s = addDays(v, -dow); const l = lbl(s.y, s.m, s.d, { month: "short", day: "numeric" }); return { key: `${s.y}-${pad(s.m)}-${pad(s.d)}`, label: () => `Week of ${l()}` }; }
  return { key: `${v.y}-${pad(v.m)}-${pad(v.d)}`, label: lbl(v.y, v.m, v.d, { month: "short", day: "numeric" }) };
}
/** Only buckets that contain recorded money or refunds are returned: a bucket with nothing recorded is absent, never drawn as a measured zero. */
export function periodBuckets(byEntity: Map<string, Ev[]>, b: Bounds | null, nowMs: number, tz: string): { size: "day" | "week" | "month"; buckets: Bucket[] } {
  const rows: Ev[] = []; for (const all of byEntity.values()) for (const e of effective(all)) if ((MONEY_IN.has(e.kind) || e.kind === "refund_issued") && inRange(e.at.getTime(), b, nowMs)) rows.push(e);
  const first = rows.reduce((m, e) => Math.min(m, e.at.getTime()), nowMs);
  const size = bucketSize(b, first, nowMs); const by = new Map<string, Bucket>();
  for (const e of rows.sort((x, y) => x.at.getTime() - y.at.getTime())) {
    const k = bucketKey(e.at.getTime(), size, tz); const cur = by.get(k.key) ?? { key: k.key, label: k.label(), collectedCents: 0, refundedCents: 0, netCents: 0 };
    const c = e.amountCents ?? 0; if (e.kind === "refund_issued") { cur.refundedCents += c; cur.netCents -= c; } else { cur.collectedCents += c; cur.netCents += c; }
    by.set(k.key, cur);
  }
  return { size, buckets: [...by.values()].sort((x, y) => (x.key < y.key ? -1 : 1)) };
}

/** A missing or invalid workspace time zone falls back to UTC, and the report says so. */
export function resolveTimezone(tz: string | null | undefined): { tz: string; isDefault: boolean } {
  if (tz) { try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return { tz, isDefault: false }; } catch { /* invalid: fall through */ } }
  return { tz: "UTC", isDefault: true };
}

export interface PeriodReport {
  period: PeriodKey; label: string; timezone: string; timezoneIsDefault: boolean; startIso: string | null; endIso: string | null;
  policyNote: string; totals: PeriodTotals;
  comparison: { label: string; note: string; startIso: string; endIso: string; totals: PeriodTotals } | null;
  chart: { size: "day" | "week" | "month"; buckets: Bucket[] };
  attributionPolicy: Policy;
}
export type { Attribution };
export const POLICY_NOTE = "These are operational figures from what you recorded, not accounting statements. Each payment or refund belongs to the day you recorded it, which can be later than the day it happened. If you later mark a payment as a mistake, it leaves the period it was recorded in, so a past period can change and always shows what is true now. Corrections recorded in the period are counted separately, and refunds are counted when recorded, even if the sale was in an earlier period. Figures are in US dollars. You cannot yet enter a different business date.";

export function buildPeriodReport(byEntity: Map<string, Ev[]>, policy: Policy, key: PeriodKey, nowMs: number, tz: string, tzIsDefault: boolean): PeriodReport {
  const b = periodBounds(key, nowMs, tz); const cmp = comparisonBounds(key, nowMs, tz);
  return {
    period: key, label: PERIODS.find((p) => p.key === key)!.label, timezone: tz, timezoneIsDefault: tzIsDefault,
    startIso: b ? new Date(b.startMs).toISOString() : null, endIso: b ? new Date(b.endMs).toISOString() : null,
    policyNote: POLICY_NOTE, totals: periodTotals(byEntity, policy, b, nowMs),
    comparison: cmp ? { label: cmp.label, note: cmp.note, startIso: new Date(cmp.bounds.startMs).toISOString(), endIso: new Date(cmp.bounds.endMs).toISOString(), totals: periodTotals(byEntity, policy, cmp.bounds, nowMs) } : null,
    chart: periodBuckets(byEntity, b, nowMs, tz), attributionPolicy: policy,
  };
}

/** Percent change only where the earlier figure is a positive amount and the current one is not negative. Otherwise null: the caller shows the plain difference, never a made-up percentage. */
export function changePercent(current: number, previous: number): number | null {
  if (previous <= 0 || current < 0) return null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}
