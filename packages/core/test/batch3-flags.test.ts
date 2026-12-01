import { describe, expect, it } from "vitest";
import { batch3Enabled, batch3Flags, requireBatch3 } from "../src/batch3/flags";
import { AppError } from "../src/errors";

describe("batch 3 flags", () => {
  it("stays off unless the value is exactly 1", () => {
    expect(batch3Flags({})).toEqual({ receptionist: false, inbox: false, crew: false, integrations: false });
    expect(batch3Enabled("inbox", { WOS_FLAG_UNIFIED_INBOX: "true" })).toBe(false);
    expect(batch3Enabled("inbox", { WOS_FLAG_UNIFIED_INBOX: "0" })).toBe(false);
    expect(batch3Enabled("crew", { WOS_FLAG_CREW_PWA: "1" })).toBe(true);
  });

  it("refuses a turned-off feature as not found", () => {
    expect(() => requireBatch3("receptionist", {})).toThrow(AppError);
    try {
      requireBatch3("integrations", {});
    } catch (err) {
      expect(err).toMatchObject({ code: "NOT_FOUND" });
    }
  });
});
