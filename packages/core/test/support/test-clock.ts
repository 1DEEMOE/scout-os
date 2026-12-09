import { vi } from "vitest";

/**
 * Controlled test clock. No test may depend on the calendar date it happens to run on.
 *
 * The clock's origin is a fixed time of day (16:00:00Z = 10:00 in America/Chicago, inside quiet-hours-safe business time) on a calendar
 * day chosen by TEST_CLOCK_DATE (YYYY-MM-DD) or, by default, the next such instant that is more than 2h ahead of the real clock.
 * Constraint (documented limit): suites that mix this application clock with database now() defaults need an origin AHEAD of the
 * database clock (database time cannot be injected); a pin in the past is a configuration error for those suites.
 * Every other instant a test needs is an explicit offset from `origin` (`at`, `advance`). Running the suite with
 * different TEST_CLOCK_DATE values (weekend, DST change, leap day, year end) proves date independence; see
 * docs/phase4/carry-forwards.md.
 */
export const CLOCK_ORIGIN_HOUR_UTC = 16;
const MIN_LEAD_MS = 2 * 3_600_000;

export function clockOrigin(env: Record<string, string | undefined> = process.env, realNow: number = Date.now()): Date {
  const pin = env.TEST_CLOCK_DATE;
  if (pin !== undefined) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(pin)) throw new Error(`TEST_CLOCK_DATE must be YYYY-MM-DD, got ${JSON.stringify(pin)}`);
    const d = new Date(`${pin}T${String(CLOCK_ORIGIN_HOUR_UTC).padStart(2, "0")}:00:00.000Z`);
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== pin) throw new Error(`TEST_CLOCK_DATE is not a real calendar date: ${pin}`);
    return d;
  }
  // default: the first 16:00Z that is more than MIN_LEAD_MS after the real clock, so the controlled instant is never behind the database's own now()
  const n = new Date(realNow + MIN_LEAD_MS);
  let t = Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate(), CLOCK_ORIGIN_HOUR_UTC);
  if (t <= realNow + MIN_LEAD_MS) t += 24 * 3_600_000;
  return new Date(t);
}

export class TestClock {
  readonly origin: Date;
  constructor(origin: Date = clockOrigin()) { this.origin = origin; }
  /** An instant `ms` after the origin (negative = before). */
  at(ms: number): Date { return new Date(this.origin.getTime() + ms); }
  /** Freeze `Date` at the origin (only Date is faked, so timers and I/O keep working). */
  install(): this { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(this.origin); return this; }
  set(ms: number): void { vi.setSystemTime(this.at(ms)); }
  advance(ms: number): void { vi.setSystemTime(new Date(Date.now() + ms)); }
  restore(): void { vi.useRealTimers(); }
}
export const HOUR = 3_600_000;
