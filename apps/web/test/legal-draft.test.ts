import { describe, expect, it } from "vitest";
import { LEGAL_DRAFT, PRIVACY_DRAFT, TERMS_DRAFT } from "../src/legal/draft";

describe("draft legal pages", () => {
  it("stay unpublished and do not invent a legal commitment", () => {
    expect(LEGAL_DRAFT.reviewedByCounsel).toBe(false);
    expect(LEGAL_DRAFT.robots).toEqual({ index: false, follow: false });
    expect(LEGAL_DRAFT.banner).toMatch(/DRAFT/);
    const text = [...PRIVACY_DRAFT.subprocessors, ...TERMS_DRAFT.points, LEGAL_DRAFT.banner].join("\n");
    expect(text).not.toMatch(/\[[A-Z][a-z]/);
    expect(text).toMatch(/Limited Use/);
    expect(text).toMatch(/Stripe/);
    expect(text).toMatch(/Twilio/);
    expect(text).toMatch(/Anthropic/);
    expect(text).not.toMatch(/SOC 2|HIPAA|bank-level/i);
  });
});