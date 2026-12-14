import { describe, expect, it } from "vitest";
import { Keyring } from "../src/signals/verification/contact-key";
import { SecretKey } from "../src/signals/verification/crypto";
import { ledgerDecision, lookupKeys, setContactKeyring, writeKey, type LedgerPort } from "../src/compliance/ledger-adapter";
import { effectiveState } from "../src/compliance/ledger-state";

const fake = (n: number) => SecretKey.fromBytes(new Uint8Array(32).fill(n));
const T = "00000000-0000-4000-8000-000000000001";
const port = (o: Partial<LedgerPort> & { st?: string }): LedgerPort => ({ adopted: async () => true, state: async () => (o.st ?? "no_record") as never, ...o });

describe("ledger dual-read adapter", () => {
  it("is inert when the ledger table is not adopted (legacy decides)", async () => {
    const p = port({ adopted: async () => false });
    expect((await ledgerDecision(p, T, "sms", "+12025550123", false)).blocked).toBe(false);
    expect((await ledgerDecision(p, T, "sms", "+12025550123", true)).blocked).toBe(true);
  });
  it("fails closed when adoption cannot be determined, keyring missing, or the query errors", async () => {
    setContactKeyring(undefined);
    expect((await ledgerDecision(port({ adopted: async () => { throw new Error("x"); } }), T, "sms", "+12025550123", false)).blocked).toBe(true);
    expect((await ledgerDecision(port({}), T, "sms", "+12025550123", false)).reason).toBe("ledger_unreadable");
    setContactKeyring(new Keyring({ 1: fake(1) }, 1));
    expect((await ledgerDecision(port({ state: async () => { throw new Error("db"); } }), T, "sms", "+12025550123", false)).reason).toBe("ledger_unreadable");
  });
  it("any suppression wins; legacy-suppressed vs ledger-consented is a conflict; no_record is not permission to override legacy", async () => {
    setContactKeyring(new Keyring({ 1: fake(1) }, 1));
    expect((await ledgerDecision(port({ st: "suppressed" }), T, "sms", "+12025550123", false)).blocked).toBe(true);
    const c = await ledgerDecision(port({ st: "consented" }), T, "sms", "+12025550123", true);
    expect(c.blocked).toBe(true); expect(c.conflict).toBe(true);
    expect((await ledgerDecision(port({ st: "no_record" }), T, "sms", "+12025550123", true)).blocked).toBe(true);
    expect((await ledgerDecision(port({ st: "consented" }), T, "sms", "+12025550123", false)).blocked).toBe(false);
  });
  it("lookup keys cover every key version, both phone channels, and email case variants", () => {
    const ring = new Keyring({ 1: fake(1), 2: fake(2) }, 2);
    expect(lookupKeys(ring, T, "sms", "+12025550123")).toHaveLength(4);
    const a = lookupKeys(ring, T, "email", "A@X.com"), b = lookupKeys(ring, T, "email", "a@x.COM");
    expect(a.filter((k) => b.includes(k)).length).toBeGreaterThanOrEqual(2); // folded candidate keys (one per version) match across case variants
    // a writer's key (active version) is always among the reader's keys, even after rotation
    const old = new Keyring({ 1: fake(1) }, 1), w = writeKey(old, T, "sms", "+12025550123").hmac;
    expect(lookupKeys(ring, T, "voice", "+12025550123")).toContain(w);
    expect(lookupKeys(ring, T, "email", "John@X.com")).toContain(writeKey(ring, T, "email", "JOHN@x.com").hmac);
  });
  it("retraction never restores consent (reference calculator has no retraction kind)", () => {
    const e = [{ seq: 1, channel: "sms", scope: "channel_only", kind: "suppress", independentEvidence: false, contactKey: "k" }] as never;
    expect(effectiveState(e, "sms", ["k"])).toBe("suppressed");
  });
});
