import { describe, expect, it } from "vitest";
import { microsToCents, money, usdToCents } from "../src/app/money";

describe("money formatting", () => {
  it("shows two decimals and thousands separators", () => {
    expect(money(120_000)).toBe("$1,200.00");
    expect(money(5)).toBe("$0.05");
    expect(money(987_654_321)).toBe("$9,876,543.21");
  });
  it("zero and unavailable are never the same", () => {
    expect(money(0)).toBe("$0.00");
    expect(money(null)).toBe("—");
    expect(money(undefined)).toBe("—");
    expect(money(null)).not.toBe(money(0));
  });
  it("negative amounts keep their sign", () => {
    expect(money(-7_650)).toBe("-$76.50");
  });
  it("uses the currency it is given and does not guess one", () => {
    expect(money(100_000, "eur")).toContain("€");
    expect(money(100_000, "usd")).toBe("$1,000.00");
  });
  it("report dollars and usage micros convert to cents without changing the value", () => {
    expect(usdToCents(1200)).toBe(120_000);
    expect(usdToCents(76.5)).toBe(7_650);
    expect(usdToCents(0.1 + 0.2)).toBe(30);               // floating point never leaks into a displayed cent
    expect(microsToCents(1_234_567)).toBe(123);           // $1.234567 shows as $1.23
    expect(money(microsToCents(0))).toBe("$0.00");
  });
});
