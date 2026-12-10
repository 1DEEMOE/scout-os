import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Keyring } from "../src/signals/verification/contact-key";
import { SecretKey } from "../src/signals/verification/crypto";
import { orgKeysAllVersions } from "../src/demand/suppression-keys";
import { orgKeyOf } from "../src/demand/suppression";

// The ledger port is the only thing replaced: what it says about each subject key. The gate, key derivation and contact lookup are the real code.
const ledger = vi.hoisted(() => ({ adopted: true, throwing: false, blockedKeys: new Set<string>(), asked: [] as string[][] }));
vi.mock("../src/compliance/ledger-adapter", async (orig) => {
  const actual = await orig<typeof import("../src/compliance/ledger-adapter")>();
  return { ...actual, txLedgerPort: () => ({
    adopted: async () => { if (ledger.throwing) throw new Error("down"); return ledger.adopted; },
    state: async (_c: string, keys: string[]) => { ledger.asked.push(keys); return keys.some((k) => ledger.blockedKeys.has(k)) ? "suppressed" : "no_record"; },
  }) };
});
vi.mock("../src/compliance/dispatch-hold", () => ({ dispatchHeld: async () => false }));

import { setContactKeyring } from "../src/compliance/ledger-adapter";
import { checkSuppression, SuppressedRecipient } from "../src/compliance/suppression-gate";

const T = "00000000-0000-4000-8000-0000000000a1";
const ring = new Keyring({ 1: SecretKey.fromBytes(new Uint8Array(32).fill(7)) }, 1);
const rows = vi.hoisted(() => ({ contacts: [] as { e: string | null; p: string | null; company: string | null }[] }));
const tx = { execute: async () => [], select: (cols: Record<string, unknown>) => ({ from: () => ({ where: async () => ("v" in cols ? [] : rows.contacts) }) }) } as never;
const block = (ns: "org" | "orgc", name: string) => orgKeysAllVersions(ring, T, ns, orgKeyOf(name)).forEach((k) => ledger.blockedKeys.add(k));

beforeEach(() => { ledger.adopted = true; ledger.throwing = false; ledger.blockedKeys.clear(); ledger.asked = []; rows.contacts = [{ e: "pat@acme-fleet.example", p: null, company: "Acme Fleet LLC" }]; setContactKeyring(ring); });
afterAll(() => setContactKeyring(undefined));

describe("communication gate: organization suppression", () => {
  it("an organization suppression that includes its contacts blocks a known contact of that organization", async () => {
    block("orgc", "Acme Fleet LLC");
    await expect(checkSuppression(tx, T, "email", "pat@acme-fleet.example")).rejects.toMatchObject({ reason: "opted_out" });
  });
  it("a plain organization suppression does NOT silently block contacts (scope is explicit)", async () => {
    block("org", "Acme Fleet LLC");
    await expect(checkSuppression(tx, T, "email", "pat@acme-fleet.example")).resolves.toMatchObject({ normalized: "pat@acme-fleet.example" });
  });
  it("another organization's suppression does not affect this contact", async () => {
    block("orgc", "Other Co");
    await expect(checkSuppression(tx, T, "email", "pat@acme-fleet.example")).resolves.toBeTruthy();
  });
  it("another tenant's key namespace does not match (tenant isolation)", async () => {
    orgKeysAllVersions(ring, "00000000-0000-4000-8000-0000000000b2", "orgc", orgKeyOf("Acme Fleet LLC")).forEach((k) => ledger.blockedKeys.add(k));
    await expect(checkSuppression(tx, T, "email", "pat@acme-fleet.example")).resolves.toBeTruthy();
  });
  it("an unreadable ledger fails closed", async () => {
    ledger.throwing = true;
    await expect(checkSuppression(tx, T, "email", "pat@acme-fleet.example")).rejects.toBeInstanceOf(SuppressedRecipient);
  });
  it("an adopted ledger without a keyring fails closed", async () => {
    setContactKeyring(undefined);
    await expect(checkSuppression(tx, T, "email", "pat@acme-fleet.example")).rejects.toMatchObject({ reason: "suppression_unreadable" });
  });
  it("a contact with no organization on record is checked on the contact subject only", async () => {
    rows.contacts = [{ e: "pat@acme-fleet.example", p: null, company: null }];
    block("orgc", "Acme Fleet LLC");
    await expect(checkSuppression(tx, T, "email", "pat@acme-fleet.example")).resolves.toBeTruthy();
  });
  it("when the ledger is not adopted the organization check is inert and legacy rules apply", async () => {
    ledger.adopted = false; block("orgc", "Acme Fleet LLC");
    await expect(checkSuppression(tx, T, "email", "pat@acme-fleet.example")).resolves.toBeTruthy();
  });
});
