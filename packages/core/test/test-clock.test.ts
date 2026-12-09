import { afterEach, describe, expect, it } from "vitest";
import { TestClock, clockOrigin } from "./support/test-clock";

describe("controlled test clock", () => {
  afterEach(() => { new TestClock().restore(); });
  it("origin is a fixed time of day on the pinned date, whatever the real date", () => {
    for (const d of ["2026-12-05", "2027-03-14", "2028-02-29", "2026-12-31", "2027-11-07"]) expect(clockOrigin({ TEST_CLOCK_DATE: d }, 0).toISOString()).toBe(`${d}T16:00:00.000Z`);
    expect(clockOrigin({}, Date.UTC(2031, 0, 9, 3, 59)).toISOString()).toBe("2031-01-09T16:00:00.000Z");   // default: next 16:00Z more than 2h ahead
    expect(clockOrigin({}, Date.UTC(2031, 0, 9, 14, 0)).toISOString()).toBe("2031-01-10T16:00:00.000Z");    // 14:00Z is only 2h before 16:00Z, not MORE than 2h: roll to tomorrow
    expect(clockOrigin({}, Date.UTC(2031, 0, 9, 16, 0)).toISOString()).toBe("2031-01-10T16:00:00.000Z");    // never behind the real clock
    expect(clockOrigin({}, Date.UTC(2028, 1, 28, 20, 0)).toISOString()).toBe("2028-02-29T16:00:00.000Z");   // leap day
  });
  it("rejects malformed and impossible pins instead of silently rolling over", () => {
    for (const bad of ["2027-02-30", "2027-13-01", "27-01-01", "2027-1-1", ""]) expect(() => clockOrigin({ TEST_CLOCK_DATE: bad }, 0), bad).toThrow();
  });
  it("freezes Date at the origin and advances only explicitly", () => {
    const c = new TestClock(new Date("2028-02-29T16:00:00.000Z")).install();
    expect(new Date().toISOString()).toBe("2028-02-29T16:00:00.000Z");
    c.advance(24 * 3_600_000); expect(new Date().toISOString()).toBe("2028-03-01T16:00:00.000Z");   // leap day rolls correctly
    c.set(0); expect(new Date().toISOString()).toBe("2028-02-29T16:00:00.000Z");
  });
});
