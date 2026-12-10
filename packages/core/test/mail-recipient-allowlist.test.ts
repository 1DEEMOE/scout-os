import { describe, expect, it } from "vitest";
import { recipientAllowed } from "../src/mail/dispatch";

describe("staging mail recipient allow-list", () => {
  it("is inert when unset", () => { expect(recipientAllowed("anyone@example.com", {})).toBe(true); });
  it("allows only listed recipients, case-insensitively", () => {
    const env = { WOS_MAIL_ALLOWED_RECIPIENTS: "Owner@Example.com, second@example.com" };
    expect(recipientAllowed("owner@example.com", env)).toBe(true);
    expect(recipientAllowed("SECOND@example.com", env)).toBe(true);
    expect(recipientAllowed("customer@example.com", env)).toBe(false);
    expect(recipientAllowed("owner@example.com.evil.test", env)).toBe(false);
  });
  it("an empty list blocks everyone (fail closed)", () => { expect(recipientAllowed("owner@example.com", { WOS_MAIL_ALLOWED_RECIPIENTS: "" })).toBe(false); });
});
