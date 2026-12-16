import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Only the ledger port is replaced (what the ledger says per key). The gate, the keyring loading from WOS_SIGNAL_KEYRING_CONTACT and key derivation are real.
const ledger = vi.hoisted(() => ({ adopted: true, blockedKeys: new Set<string>(), state: undefined as string | undefined }));
vi.mock("../src/compliance/ledger-adapter", async (orig) => {
  const actual = await orig<typeof import("../src/compliance/ledger-adapter")>();
  return { ...actual, txLedgerPort: () => ({
    adopted: async () => ledger.adopted,
    state: async (_c: string, keys: string[]) => ledger.state ?? (keys.some((k) => ledger.blockedKeys.has(k)) ? "suppressed" : "no_record"),
  }) };
});
vi.mock("../src/compliance/dispatch-hold", () => ({ dispatchHeld: async () => false }));

import { getContactKeyring, resetContactKeyring, writeKey } from "../src/compliance/ledger-adapter";
import { checkSuppression } from "../src/compliance/suppression-gate";
import { logger } from "../src/logger";

const T = "00000000-0000-4000-8000-0000000000d1";
const EMAIL = "pat@acme-fleet.example";
const tx = { execute: async () => [], select: (cols: Record<string, unknown>) => ({ from: () => ({ where: async () => ("v" in cols ? [] : [{ e: EMAIL, p: null, company: "Acme Fleet LLC" }]) }) }) } as never;

beforeEach(() => { ledger.adopted = true; ledger.blockedKeys.clear(); ledger.state = undefined; resetContactKeyring(); vi.spyOn(logger, "error").mockImplementation(() => undefined as never); });
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); resetContactKeyring(); });

describe("outbound gate with the ledger adopted and the keyring from configuration", () => {
  it("allows an outbound email when WOS_SIGNAL_KEYRING_CONTACT is set and nothing is suppressed (the production bug)", async () => {
    vi.stubEnv("WOS_SIGNAL_KEYRING_CONTACT", JSON.stringify({ active: 1, keys: { 1: randomBytes(32).toString("base64") } }));
    await expect(checkSuppression(tx, T, "email", EMAIL)).resolves.toMatchObject({ normalized: EMAIL });
  });
  it("still refuses a recipient the ledger suppresses under the configured key", async () => {
    vi.stubEnv("WOS_SIGNAL_KEYRING_CONTACT", JSON.stringify({ active: 1, keys: { 1: randomBytes(32).toString("base64") } }));
    ledger.blockedKeys.add(writeKey(getContactKeyring()!, T, "email", EMAIL).hmac);
    await expect(checkSuppression(tx, T, "email", EMAIL)).rejects.toMatchObject({ reason: "opted_out" });
  });
  it("still refuses when the ledger answers something it cannot interpret", async () => {
    vi.stubEnv("WOS_SIGNAL_KEYRING_CONTACT", JSON.stringify({ active: 1, keys: { 1: randomBytes(32).toString("base64") } }));
    ledger.state = "cleared";
    await expect(checkSuppression(tx, T, "email", EMAIL)).rejects.toMatchObject({ reason: "suppression_unreadable" });
  });
  it("refuses (fail closed, logged) when the keyring is not configured", async () => {
    vi.stubEnv("WOS_SIGNAL_KEYRING_CONTACT", "");
    await expect(checkSuppression(tx, T, "email", EMAIL)).rejects.toMatchObject({ reason: "suppression_unreadable" });
    expect(logger.error).toHaveBeenCalledWith({ variable: "WOS_SIGNAL_KEYRING_CONTACT", code: "missing_secret" }, expect.stringMatching(/config error/));
  });
});
