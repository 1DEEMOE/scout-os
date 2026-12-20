import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  contactKeyringStatus, getContactKeyring, ledgerDecision, logContactKeyringStatus, lookupKeys, resetContactKeyring, setContactKeyring, writeKey, type LedgerPort,
} from "../src/compliance/ledger-adapter";
import { loadSignalKeyrings } from "../src/signals/gateway/keyring-config";
import { Keyring } from "../src/signals/verification/contact-key";
import { SecretKey } from "../src/signals/verification/crypto";
import { logger } from "../src/logger";

/**
 * Runtime (non-test-injected) wiring of the communication-ledger contact keyring. Before this, the keyring was only ever set by tests, so in the
 * real web process and worker an adopted ledger (proposed 0050) made every outbound email/SMS "ledger_unreadable". These tests never call
 * setContactKeyring except where the override itself is under test: the keyring comes from WOS_SIGNAL_KEYRING_CONTACT, as on Render.
 */
const T = "00000000-0000-4000-8000-0000000000c1";
const PHONE = "+12025550123";
const b64 = () => randomBytes(32).toString("base64");
const ringJson = (keys: Record<number, string>, active: number) => JSON.stringify({ active, keys });
const port = (o: Partial<LedgerPort> & { st?: unknown; seen?: string[][] } = {}): LedgerPort => ({
  adopted: async () => true,
  state: async (_c, keys) => { o.seen?.push(keys); return ("st" in o ? o.st : "no_record") as never; },
  ...o,
});

let errorSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => { resetContactKeyring(); errorSpy = vi.spyOn(logger, "error").mockImplementation(() => undefined as never); });
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); resetContactKeyring(); });

describe("ledger keyring: loaded from configuration at runtime", () => {
  it("loads WOS_SIGNAL_KEYRING_CONTACT from the environment without any test injection", () => {
    vi.stubEnv("WOS_SIGNAL_KEYRING_CONTACT", ringJson({ 1: b64(), 2: b64() }, 2));
    const ring = getContactKeyring();
    expect(ring).toBeInstanceOf(Keyring);
    expect(ring?.activeVersion).toBe(2);
    expect(ring?.versions()).toEqual([1, 2]);
    expect(contactKeyringStatus()).toEqual({ ok: true, source: "env", activeVersion: 2, versions: [1, 2] });
  });

  it("derives the same contact keys as the signal gateway's loader (one master, identical keys on every path)", async () => {
    const contact = ringJson({ 1: b64() }, 1);
    const env = { WOS_SIGNAL_KEYRING_CONTACT: contact, WOS_SIGNAL_KEYRING_REPLAY: ringJson({ 1: b64() }, 1), WOS_SIGNAL_KEYRING_ENDPOINT: ringJson({ 1: b64() }, 1) };
    vi.stubEnv("WOS_SIGNAL_KEYRING_CONTACT", contact);
    const gatewayRing = loadSignalKeyrings(env).contact;
    const seen: string[][] = [];
    await ledgerDecision(port({ seen }), T, "sms", PHONE, false);
    expect(seen[0]).toEqual(lookupKeys(gatewayRing, T, "sms", PHONE));
    expect(seen[0]).toContain(writeKey(gatewayRing, T, "sms", PHONE).hmac);
  });

  it("re-reads the variable when its value changes (rotation), keeping old versions readable", () => {
    const k1 = b64();
    vi.stubEnv("WOS_SIGNAL_KEYRING_CONTACT", ringJson({ 1: k1 }, 1));
    expect(getContactKeyring()?.activeVersion).toBe(1);
    vi.stubEnv("WOS_SIGNAL_KEYRING_CONTACT", ringJson({ 1: k1, 2: b64() }, 2));
    expect(getContactKeyring()?.activeVersion).toBe(2);
    expect(getContactKeyring()?.versions()).toEqual([1, 2]);
  });

  it("an injected keyring still overrides configuration, and reset returns to configuration", () => {
    vi.stubEnv("WOS_SIGNAL_KEYRING_CONTACT", ringJson({ 1: b64() }, 1));
    const injected = new Keyring({ 3: SecretKey.fromBytes(new Uint8Array(32).fill(3)) }, 3);
    setContactKeyring(injected);
    expect(getContactKeyring()).toBe(injected);
    resetContactKeyring();
    expect(getContactKeyring()?.activeVersion).toBe(1);
  });
});

describe("ledger keyring: sends with a valid ledger", () => {
  beforeEach(() => vi.stubEnv("WOS_SIGNAL_KEYRING_CONTACT", ringJson({ 1: b64() }, 1)));

  it("allows a send when the adopted ledger has no record or a consent (no legacy suppression)", async () => {
    expect(await ledgerDecision(port({ st: "no_record" }), T, "sms", PHONE, false)).toEqual({ blocked: false, reason: "clear", conflict: false });
    expect(await ledgerDecision(port({ st: "consented" }), T, "email", "pat@example.com", false)).toEqual({ blocked: false, reason: "clear", conflict: false });
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("still blocks a ledger suppression or revocation, and a legacy suppression", async () => {
    expect(await ledgerDecision(port({ st: "suppressed" }), T, "sms", PHONE, false)).toMatchObject({ blocked: true, reason: "ledger_suppressed" });
    expect(await ledgerDecision(port({ st: "revoked" }), T, "sms", PHONE, false)).toMatchObject({ blocked: true, reason: "ledger_suppressed" });
    expect(await ledgerDecision(port({ st: "no_record" }), T, "sms", PHONE, true)).toMatchObject({ blocked: true, reason: "legacy_suppressed" });
  });
});

describe("ledger keyring: unreadable or tampered ledger data still fails closed", () => {
  beforeEach(() => vi.stubEnv("WOS_SIGNAL_KEYRING_CONTACT", ringJson({ 1: b64() }, 1)));

  it("a failing ledger query or adoption check is unreadable", async () => {
    expect(await ledgerDecision(port({ state: async () => { throw new Error("permission denied"); } }), T, "sms", PHONE, false)).toMatchObject({ blocked: true, reason: "ledger_unreadable" });
    expect(await ledgerDecision(port({ adopted: async () => { throw new Error("down"); } }), T, "sms", PHONE, false)).toMatchObject({ blocked: true, reason: "ledger_unreadable" });
  });

  it("an unknown, empty or null ledger state is unreadable, never clear", async () => {
    for (const st of ["cleared", "", "SUPPRESSED", "undefined", "null", null, undefined, 1, {}]) {
      const s = st === undefined ? port({ state: async () => undefined as never }) : port({ st });
      expect(await ledgerDecision(s, T, "sms", PHONE, false), String(st)).toEqual({ blocked: true, reason: "ledger_unreadable", conflict: false, detail: "unexpected_state" });
    }
  });
});

describe("ledger keyring: missing or invalid configuration", () => {
  it("missing: an adopted ledger refuses the send with an explicit, logged configuration error (fail closed)", async () => {
    vi.stubEnv("WOS_SIGNAL_KEYRING_CONTACT", "");
    expect(contactKeyringStatus()).toEqual({ ok: false, source: "env", variable: "WOS_SIGNAL_KEYRING_CONTACT", error: "missing_secret" });
    const d = await ledgerDecision(port(), T, "sms", PHONE, false);
    expect(d).toEqual({ blocked: true, reason: "ledger_unreadable", conflict: false, detail: "keyring_unconfigured" });
    await ledgerDecision(port(), T, "email", "pat@example.com", false);
    expect(errorSpy).toHaveBeenCalledTimes(1); // logged once per process and cause, not once per recipient
    const [fields, msg] = errorSpy.mock.calls[0] as [Record<string, unknown>, string];
    expect(fields).toEqual({ variable: "WOS_SIGNAL_KEYRING_CONTACT", code: "missing_secret" });
    expect(msg).toMatch(/config error.*WOS_SIGNAL_KEYRING_CONTACT/);
  });

  it("malformed or weak values are configuration errors too, and are never logged", async () => {
    const short = Buffer.alloc(8, 1).toString("base64");
    for (const [raw, code] of [["not json", "malformed_secret"], [JSON.stringify({ active: 1 }), "malformed_secret"], [ringJson({ 1: short }, 1), undefined], [ringJson({ 1: b64() }, 2), "unsupported_key_version"]] as const) {
      resetContactKeyring();
      vi.stubEnv("WOS_SIGNAL_KEYRING_CONTACT", raw);
      const st = contactKeyringStatus();
      expect(st.ok, raw).toBe(false);
      if (code && !st.ok) expect(st.error).toBe(code);
      expect(await ledgerDecision(port({ st: "no_record" }), T, "sms", PHONE, false)).toMatchObject({ blocked: true, detail: "keyring_unconfigured" });
      expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(raw.length > 12 ? raw.slice(8, 40) : "\u0000never");
    }
  });

  it("before the ledger is adopted a missing keyring changes nothing (legacy rules decide)", async () => {
    vi.stubEnv("WOS_SIGNAL_KEYRING_CONTACT", "");
    expect(await ledgerDecision(port({ adopted: async () => false }), T, "sms", PHONE, false)).toEqual({ blocked: false, reason: "inert", conflict: false });
    expect(await ledgerDecision(port({ adopted: async () => false }), T, "sms", PHONE, true)).toMatchObject({ blocked: true, reason: "legacy_suppressed" });
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("the startup report names the variable and versions only: info when configured, error when missing", () => {
    const log = { info: vi.fn(), error: vi.fn() };
    const key = b64();
    vi.stubEnv("WOS_SIGNAL_KEYRING_CONTACT", ringJson({ 1: key }, 1));
    expect(logContactKeyringStatus(log).ok).toBe(true);
    expect(log.info).toHaveBeenCalledWith({ variable: "WOS_SIGNAL_KEYRING_CONTACT", activeVersion: 1, versions: [1] }, "communication ledger keyring loaded");
    resetContactKeyring();
    vi.stubEnv("WOS_SIGNAL_KEYRING_CONTACT", "");
    expect(logContactKeyringStatus(log).ok).toBe(false);
    expect(log.error).toHaveBeenCalledWith({ variable: "WOS_SIGNAL_KEYRING_CONTACT", code: "missing_secret" }, expect.stringMatching(/config error/));
    expect(JSON.stringify([log.info.mock.calls, log.error.mock.calls])).not.toContain(key);
  });
});
