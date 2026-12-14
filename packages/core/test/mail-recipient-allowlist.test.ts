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

import { allowedRecipientsOnly, type MailSender, type OutboundMail } from "../src/mail/sender";
describe("provider-level recipient guard (covers every send path)", () => {
  const sent: OutboundMail[] = [];
  const inner: MailSender = { name: "fake", mock: false, async send(m) { sent.push(m); return { id: "1" }; } };
  const guard = allowedRecipientsOnly(inner, { WOS_MAIL_ALLOWED_RECIPIENTS: "owner@example.com" });
  const mail = (to: string, headers?: Record<string, string>): OutboundMail => ({ to, subject: "s", text: "t", headers });
  it("delivers only to the listed recipient", async () => {
    await guard.send(mail("Owner@Example.com"));
    expect(sent).toHaveLength(1);
  });
  it("blocks unlisted, multi-recipient and Cc/Bcc/To/Reply-To attempts", async () => {
    for (const m of [mail("customer@example.com"), mail("owner@example.com,customer@example.com"), mail("owner@example.com;x@y.test"), mail("owner@example.com", { Bcc: "x@y.test" }), mail("owner@example.com", { cc: "x@y.test" }), mail("owner@example.com", { "Reply-To": "x@y.test" })])
      await expect(guard.send(m)).rejects.toThrow(/recipient_not_allowlisted/);
    expect(sent).toHaveLength(1);
  });
  it("an empty list blocks everyone; unset list leaves the sender untouched", async () => {
    await expect(allowedRecipientsOnly(inner, { WOS_MAIL_ALLOWED_RECIPIENTS: "" }).send(mail("owner@example.com"))).rejects.toThrow();
    expect(allowedRecipientsOnly(inner, {})).toBe(inner);
  });
});
